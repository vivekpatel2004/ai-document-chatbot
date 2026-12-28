
import json
import hashlib
import re
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from app.services.db_connection import (
    DB_PATH,
    current_provider,
    execute_transaction_batch,
    get_connection,
)
from app.services.performance import measure_stage


EMBEDDING_MODEL = "gemini-embedding-001"
EMBEDDING_DIMENSION = 768
EMBEDDING_BYTES = EMBEDDING_DIMENSION * 4


def get_db():
    """Compatibility alias for the database connection context manager."""
    @contextmanager
    def measured_connection():
        with measure_stage("database"):
            with get_connection() as connection:
                yield _TimedConnection(connection)

    return measured_connection()


def _statement_label(query: str) -> str:
    """Return a low-cardinality SQL label without logging SQL or parameters."""
    operation_match = re.match(r"\s*([A-Za-z]+)", query)
    operation = operation_match.group(1).lower() if operation_match else "other"
    tables = []
    for table in re.findall(
        r"\b(?:FROM|JOIN|INTO|UPDATE|TABLE|ON)\s+[\"`]?([A-Za-z_][A-Za-z0-9_]*)",
        query,
        re.IGNORECASE,
    ):
        name = table.lower()
        if name not in tables and name not in {"if", "not", "exists", "set"}:
            tables.append(name)
    table_label = "_".join(tables[:3]) or "unknown"
    return f"{operation}_{table_label}"


class _TimedConnection:
    """Transparent DB-API proxy that times each SQL statement, including direct calls."""

    def __init__(self, connection):
        self._connection = connection

    def execute(self, query, parameters=()):
        with measure_stage(f"db_statement:{_statement_label(query)}"):
            return self._connection.execute(query, parameters)

    def executemany(self, query, parameters):
        with measure_stage(f"db_statement:{_statement_label(query)}"):
            return self._connection.executemany(query, parameters)

    def executescript(self, query):
        with measure_stage(f"db_statement:{_statement_label(query)}"):
            return self._connection.executescript(query)

    def __getattr__(self, name):
        return getattr(self._connection, name)


_DOCUMENT_CACHE_TTL_SECONDS = 10.0
_DOCUMENT_CACHE_MAX_ENTRIES = 512
_document_cache_lock = threading.RLock()
_document_cache: OrderedDict[tuple[str, str], tuple[float, dict]] = OrderedDict()
_document_list_cache: OrderedDict[
    tuple[str, str | None], tuple[float, list[dict]]
] = OrderedDict()


def _cache_read(cache: OrderedDict, key):
    now = time.monotonic()
    with _document_cache_lock:
        value = cache.get(key)
        if value is None:
            return None
        expires_at, payload = value
        if expires_at <= now:
            cache.pop(key, None)
            return None
        cache.move_to_end(key)
        return payload


def _cache_write(cache: OrderedDict, key, payload) -> None:
    with _document_cache_lock:
        cache[key] = (time.monotonic() + _DOCUMENT_CACHE_TTL_SECONDS, payload)
        cache.move_to_end(key)
        while len(cache) > _DOCUMENT_CACHE_MAX_ENTRIES:
            cache.popitem(last=False)


def _invalidate_document_cache(owner_id: str | None = None, document_id: str | None = None) -> None:
    """Invalidate private document metadata and list entries after mutations."""
    with _document_cache_lock:
        if owner_id is None and document_id is None:
            _document_cache.clear()
            _document_list_cache.clear()
            return
        if document_id is not None:
            for key in list(_document_cache):
                if key[1] == document_id and (owner_id is None or key[0] == owner_id):
                    _document_cache.pop(key, None)
        elif owner_id is not None:
            for key in list(_document_cache):
                if key[0] == owner_id:
                    _document_cache.pop(key, None)
        for key in list(_document_list_cache):
            if owner_id is None or key[0] == owner_id:
                _document_list_cache.pop(key, None)


def _row_to_dict(row, description):
    if row is None:
        return None
    if hasattr(row, "keys"):
        return {key: row[key] for key in row.keys()}
    return {column[0]: value for column, value in zip(description, row)}


_REQUIRED_TABLES = {
    "conversations",
    "documents",
    "chunks",
    "messages",
    "users",
    "sessions",
    "conversation_documents",
}
_REQUIRED_INDEXES = {
    "idx_documents_conversation",
    "idx_chunks_document",
    "idx_messages_conversation",
    "idx_conversations_updated",
    "idx_sessions_expiry",
    "idx_conversations_owner",
    "idx_documents_owner",
    "idx_documents_owner_hash",
    "idx_conversation_documents_owner",
}


def _schema_is_current(conn) -> bool:
    """Return True if all tables, indexes, and migrated columns already exist."""
    rows = conn.execute(
        "SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'index')"
    ).fetchall()
    tables: dict[str, str] = {}
    indexes: set[str] = set()
    for row_type, name, sql in rows:
        if row_type == "table":
            tables[name] = sql or ""
        elif row_type == "index":
            indexes.add(name)

    if not _REQUIRED_TABLES.issubset(tables) or not _REQUIRED_INDEXES.issubset(indexes):
        return False
    if not re.search(r"\bowner_id\b", tables["conversations"], re.IGNORECASE):
        return False
    if not re.search(r"\bowner_id\b", tables["documents"], re.IGNORECASE):
        return False
    if not re.search(r"\bcontent_hash\b", tables["documents"], re.IGNORECASE):
        return False
    if not re.search(r"\bembedding_model\b", tables["chunks"], re.IGNORECASE):
        return False
    return True


def init_db():
    with get_db() as conn:
        if current_provider() == "sqlite":
            conn.execute("PRAGMA journal_mode = WAL")
        # Fast lock-free check avoids holding a BEGIN IMMEDIATE write lock on
        # Turso during concurrent serverless cold starts.
        if _schema_is_current(conn):
            return
        # A write lock serializes concurrent startup migrations on both
        # SQLite and hosted SQLite-compatible providers.
        conn.execute("BEGIN IMMEDIATE")

        schema_script = """
        CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT 'New Chat',
            owner_id TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY,
            conversation_id TEXT,
            owner_id TEXT,
            content_hash TEXT,
            filename TEXT NOT NULL,
            file_type TEXT NOT NULL,
            file_size INTEGER NOT NULL DEFAULT 0,
            file_path TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'processing',
            total_pages INTEGER NOT NULL DEFAULT 0,
            total_chunks INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (conversation_id)
                REFERENCES conversations(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS chunks (
            id TEXT PRIMARY KEY,
            document_id TEXT NOT NULL,
            chunk_index INTEGER NOT NULL,
            content TEXT NOT NULL,
            page_number INTEGER,
            embedding BLOB,
            embedding_model TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (document_id)
                REFERENCES documents(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            sources TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (conversation_id)
                REFERENCES conversations(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE COLLATE NOCASE,
            password_hash TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_documents_conversation
            ON documents(conversation_id);

        CREATE INDEX IF NOT EXISTS idx_chunks_document
            ON chunks(document_id);

        CREATE INDEX IF NOT EXISTS idx_messages_conversation
            ON messages(conversation_id);

        CREATE INDEX IF NOT EXISTS idx_conversations_updated
            ON conversations(updated_at);
        CREATE INDEX IF NOT EXISTS idx_sessions_expiry
            ON sessions(expires_at);
        """
        # Each statement is executed separately so the same migration works
        # with DB-API drivers that do not implement sqlite3.executescript.
        for statement in schema_script.split(";"):
            if statement.strip():
                conn.execute(statement)

        # Add ownership columns to existing databases without changing any
        # legacy rows. NULL ownership is intentionally inaccessible to users.
        for table in ("conversations", "documents"):
            cursor = conn.execute(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
                (table,),
            )
            row = cursor.fetchone()
            definition = (row[0] if row else "") or ""
            if not re.search(r"\bowner_id\b", definition, re.IGNORECASE):
                conn.execute(f"ALTER TABLE {table} ADD COLUMN owner_id TEXT")
            if table == "documents" and not re.search(
                r"\bcontent_hash\b", definition, re.IGNORECASE
            ):
                conn.execute("ALTER TABLE documents ADD COLUMN content_hash TEXT")

        # Tag each vector with its embedding space. Existing vectors receive
        # NULL and retrieval ignores them until the resumable job replaces
        # them. Keep the old BLOBs intact so migration never destroys data.
        cursor = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunks'"
        )
        chunk_definition = (cursor.fetchone()[0] or "")
        if not re.search(r"\bembedding_model\b", chunk_definition, re.IGNORECASE):
            conn.execute("ALTER TABLE chunks ADD COLUMN embedding_model TEXT")

        conn.execute("CREATE INDEX IF NOT EXISTS idx_conversations_owner ON conversations(owner_id, updated_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(owner_id, created_at)")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_owner_hash ON documents(owner_id, content_hash) WHERE content_hash IS NOT NULL")

        conn.execute("""
            CREATE TABLE IF NOT EXISTS conversation_documents (
                conversation_id TEXT NOT NULL,
                document_id TEXT NOT NULL,
                owner_id TEXT NOT NULL,
                PRIMARY KEY (conversation_id, document_id),
                FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
                FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
                FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_conversation_documents_owner ON conversation_documents(owner_id, conversation_id)")
        conn.execute("""
            INSERT OR IGNORE INTO conversation_documents (conversation_id, document_id, owner_id)
            SELECT d.conversation_id, d.id, d.owner_id
            FROM documents d JOIN conversations c
              ON c.id = d.conversation_id AND c.owner_id = d.owner_id
            WHERE d.conversation_id IS NOT NULL AND d.owner_id IS NOT NULL
        """)



def execute(query: str, params: tuple = ()) -> int:
    with get_db() as conn:
        return execute_transaction_batch(conn, [(query, params)])[0]


def fetch_one(query: str, params: tuple = ()):
    with get_db() as conn:
        cursor = conn.execute(query, params)
        return _row_to_dict(cursor.fetchone(), cursor.description)


def fetch_all(query: str, params: tuple = ()):
    with get_db() as conn:
        cursor = conn.execute(query, params)
        return [_row_to_dict(row, cursor.description) for row in cursor.fetchall()]


# Conversations

def create_conversation(conversation_id: str, title: str = "New Chat", owner_id: str | None = None):
    with get_db() as conn:
        execute_transaction_batch(conn, [(
            "INSERT INTO conversations (id, title, owner_id) VALUES (?, ?, ?)",
            (conversation_id, title, owner_id),
        )])


def get_conversation(conversation_id: str):
    return fetch_one(
        "SELECT * FROM conversations WHERE id = ?",
        (conversation_id,),
    )


def list_conversations(owner_id: str | None = None):
    return fetch_all("""
        SELECT c.*,
            (SELECT COUNT(*) FROM conversation_documents cd
             WHERE cd.conversation_id = c.id AND cd.owner_id = c.owner_id) AS document_count,
            (SELECT COUNT(*) FROM messages m
             WHERE m.conversation_id = c.id) AS message_count
        FROM conversations c
        WHERE c.owner_id = ?
        ORDER BY c.updated_at DESC, c.rowid DESC
    """, (owner_id,))


def rename_conversation(conversation_id: str, title: str):
    return execute("""
        UPDATE conversations
        SET title = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    """, (title, conversation_id))


def delete_conversation(conversation_id: str, owner_id: str | None = None):
    if owner_id is None:
        result = execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))
    else:
        result = execute(
            "DELETE FROM conversations WHERE id = ? AND owner_id = ?",
            (conversation_id, owner_id),
        )
    if result:
        _invalidate_document_cache(owner_id)
    return result


def clear_conversation(conversation_id: str):
    return execute(
        "DELETE FROM messages WHERE conversation_id = ?",
        (conversation_id,),
    )


def claim_unowned_data(owner_id: str) -> tuple[int, int]:
    """Assign legacy ownerless conversations and documents atomically."""
    with get_db() as conn:
        results = execute_transaction_batch(conn, [
            (
                "UPDATE conversations SET owner_id = ? WHERE owner_id IS NULL",
                (owner_id,),
            ),
            (
                "UPDATE documents SET owner_id = ? WHERE owner_id IS NULL",
                (owner_id,),
            ),
            ("""
            INSERT OR IGNORE INTO conversation_documents
                (conversation_id, document_id, owner_id)
            SELECT d.conversation_id, d.id, d.owner_id
            FROM documents d JOIN conversations c
              ON c.id = d.conversation_id AND c.owner_id = d.owner_id
            WHERE d.conversation_id IS NOT NULL AND d.owner_id = ?
            """, (owner_id,)),
        ], commit=False)
        return results[0], results[1]


# Documents

def create_document(
    document_id: str,
    conversation_id: str | None,
    filename: str,
    file_type: str,
    file_size: int,
    file_path: str,
    owner_id: str | None = None,
    content_hash: str | None = None,
):
    statements = [(
        """INSERT INTO documents (
            id, conversation_id, owner_id, content_hash, filename,
            file_type, file_size, file_path
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (document_id, conversation_id, owner_id, content_hash, filename,
         file_type, file_size, file_path),
    )]
    if conversation_id and owner_id:
        # Ownership is enforced in each write itself; no validation SELECT is
        # needed between the document insert and conversation association.
        statements.extend([
            ("""INSERT OR IGNORE INTO conversation_documents
                (conversation_id, document_id, owner_id)
                SELECT ?, d.id, ? FROM documents d
                JOIN conversations c ON c.id = ? AND c.owner_id = ?
                WHERE d.id = ? AND d.owner_id = ?""",
             (conversation_id, owner_id, conversation_id, owner_id,
              document_id, owner_id)),
            ("""UPDATE documents
                SET conversation_id = COALESCE(conversation_id, ?)
                WHERE id = ? AND owner_id = ?
                  AND EXISTS (SELECT 1 FROM conversations
                              WHERE id = ? AND owner_id = ?)""",
             (conversation_id, document_id, owner_id, conversation_id, owner_id)),
        ])
    with get_db() as conn:
        execute_transaction_batch(conn, statements)

    _invalidate_document_cache(owner_id, document_id)


def find_document_by_hash(owner_id: str, content_hash: str, file_size: int):
    """Find an identical owned upload, backfilling its hash lazily if needed."""
    candidates = fetch_all("""
        SELECT * FROM (
            SELECT * FROM documents
            WHERE owner_id = ? AND file_size = ? AND content_hash = ?
            UNION ALL
            SELECT * FROM documents
            WHERE owner_id = ? AND file_size = ? AND content_hash IS NULL
        ) candidates
        ORDER BY CASE WHEN content_hash = ? THEN 0 ELSE 1 END, created_at DESC
    """, (owner_id, file_size, content_hash, owner_id, file_size, content_hash))
    for document in candidates:
        if document.get("content_hash") == content_hash:
            return document
        path = Path(document["file_path"])
        if not path.is_file():
            continue
        digest = hashlib.sha256()
        with path.open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() == content_hash:
            execute("UPDATE documents SET content_hash = ? WHERE id = ? AND owner_id = ? AND content_hash IS NULL", (content_hash, document["id"], owner_id))
            _invalidate_document_cache(owner_id, document["id"])
            return fetch_one("SELECT * FROM documents WHERE id = ? AND owner_id = ?", (document["id"], owner_id))
    return None


def get_document(document_id: str):
    return fetch_one(
        "SELECT * FROM documents WHERE id = ?",
        (document_id,),
    )


def get_documents_for_owner(document_ids: list[str], owner_id: str) -> list[dict]:
    """Return owned documents in caller order with one cache-aware query."""
    unique_ids = list(dict.fromkeys(document_ids))
    if not unique_ids:
        return []

    found: dict[str, dict] = {}
    missing = []
    for document_id in unique_ids:
        cached = _cache_read(_document_cache, (owner_id, document_id))
        if cached is None:
            missing.append(document_id)
        else:
            found[document_id] = cached

    for start in range(0, len(missing), 500):
        batch = missing[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        rows = fetch_all(
            f"SELECT * FROM documents WHERE owner_id = ? AND id IN ({placeholders})",
            (owner_id, *batch),
        )
        for document in rows:
            found[document["id"]] = document
            _cache_write(_document_cache, (owner_id, document["id"]), document)

    return [dict(found[document_id]) for document_id in unique_ids if document_id in found]


def get_chat_documents_for_owner(
    document_ids: list[str], conversation_id: str, owner_id: str
) -> tuple[bool, list[dict]]:
    """Validate a chat's conversation and selected documents in one query."""
    unique_ids = list(dict.fromkeys(document_ids))
    if not unique_ids:
        return False, []
    placeholders = ",".join("?" for _ in unique_ids)
    rows = fetch_all(f"""
        SELECT c.id AS _conversation_id, d.*
        FROM conversations c
        LEFT JOIN documents d
          ON d.owner_id = c.owner_id AND d.id IN ({placeholders})
        WHERE c.id = ? AND c.owner_id = ?
    """, (*unique_ids, conversation_id, owner_id))
    if not rows:
        return False, []
    documents = [row for row in rows if row.get("id") is not None]
    for row in documents:
        row.pop("_conversation_id", None)
    return True, documents


def get_document_for_owner(document_id: str, owner_id: str):
    documents = get_documents_for_owner([document_id], owner_id)
    return documents[0] if documents else None


def list_documents(conversation_id: str | None = None, owner_id: str | None = None):
    if owner_id is not None:
        cached = _cache_read(_document_list_cache, (owner_id, conversation_id))
        if cached is not None:
            return [dict(document) for document in cached]
    if conversation_id:
        documents = fetch_all("""
            SELECT d.* FROM documents d
            JOIN conversation_documents cd ON cd.document_id = d.id
            WHERE cd.conversation_id = ? AND cd.owner_id = ? AND d.owner_id = ?
            ORDER BY d.created_at DESC, d.rowid DESC
        """, (conversation_id, owner_id, owner_id))
        if owner_id is not None:
            _cache_write(_document_list_cache, (owner_id, conversation_id), documents)
        return documents

    documents = fetch_all(
        "SELECT * FROM documents WHERE owner_id = ? ORDER BY created_at DESC, rowid DESC",
        (owner_id,),
    )
    if owner_id is not None:
        _cache_write(_document_list_cache, (owner_id, conversation_id), documents)
    return documents


def get_conversation_documents_for_owner(
    conversation_id: str, owner_id: str
) -> tuple[bool, list[dict]]:
    """Validate a conversation and list its owned documents in one read."""
    rows = fetch_all("""
        SELECT c.id AS conversation_exists, d.*
        FROM conversations c
        LEFT JOIN conversation_documents cd
          ON cd.conversation_id = c.id AND cd.owner_id = c.owner_id
        LEFT JOIN documents d
          ON d.id = cd.document_id AND d.owner_id = c.owner_id
        WHERE c.id = ? AND c.owner_id = ?
        ORDER BY d.created_at DESC, d.rowid DESC
    """, (conversation_id, owner_id))
    if not rows:
        return False, []
    documents = []
    for row in rows:
        if row.get("id") is None:
            continue
        row.pop("conversation_exists", None)
        documents.append(row)
        _cache_write(_document_cache, (owner_id, row["id"]), row)
    _cache_write(_document_list_cache, (owner_id, conversation_id), documents)
    return True, documents


def update_document_status(
    document_id: str,
    status: str,
    total_pages: int = 0,
    total_chunks: int = 0,
):
    result = execute("""
        UPDATE documents
        SET status = ?, total_pages = ?, total_chunks = ?
        WHERE id = ?
    """, (status, total_pages, total_chunks, document_id))
    _invalidate_document_cache(document_id=document_id)
    return result


def attach_document_to_conversation(document_id: str, conversation_id: str, owner_id: str):
    attached = attach_documents_to_conversation(
        [document_id], conversation_id, owner_id
    )
    return int(document_id in attached)


def attach_documents_to_conversation(
    document_ids: list[str], conversation_id: str, owner_id: str
) -> set[str]:
    """Validate and attach owned documents with one conditional transaction."""
    unique_ids = list(dict.fromkeys(document_ids))
    if not unique_ids:
        return set()
    attached_ids = set()
    # 250 document ids stay comfortably below SQLite/libSQL parameter limits.
    for start in range(0, len(unique_ids), 250):
        batch_ids = unique_ids[start:start + 250]
        placeholders = ",".join("?" for _ in batch_ids)
        with get_db() as conn:
            results = execute_transaction_batch(conn, [
                (f"""INSERT OR IGNORE INTO conversation_documents
                    (conversation_id, document_id, owner_id)
                    SELECT ?, d.id, ? FROM documents d
                    JOIN conversations c ON c.id = ? AND c.owner_id = ?
                    WHERE d.owner_id = ? AND d.id IN ({placeholders})""",
                 (conversation_id, owner_id, conversation_id, owner_id,
                  owner_id, *batch_ids)),
                (f"""UPDATE documents SET conversation_id = COALESCE(conversation_id, ?)
                    WHERE id IN ({placeholders}) AND owner_id = ?
                      AND EXISTS (SELECT 1 FROM conversations
                                  WHERE id = ? AND owner_id = ?)""",
                 (conversation_id, *batch_ids, owner_id,
                  conversation_id, owner_id)),
                (f"""SELECT d.id FROM documents d
                    JOIN conversations c ON c.id = ? AND c.owner_id = ?
                    WHERE d.owner_id = ? AND d.id IN ({placeholders})""",
                 (conversation_id, owner_id, owner_id, *batch_ids), True),
            ])
            attached_ids.update(row[0] for row in results[-1]["rows"])
    _invalidate_document_cache(owner_id)
    return attached_ids


def delete_document(document_id: str, owner_id: str | None = None):
    if owner_id is None:
        result = execute("DELETE FROM documents WHERE id = ?", (document_id,))
    else:
        result = execute(
            "DELETE FROM documents WHERE id = ? AND owner_id = ?",
            (document_id, owner_id),
        )
    if result:
        _invalidate_document_cache(owner_id, document_id)
    return result


# Chunks

def add_chunk(
    chunk_id: str,
    document_id: str,
    chunk_index: int,
    content: str,
    page_number: int | None = None,
    embedding: bytes | None = None,
    embedding_model: str | None = None,
):
    execute("""
        INSERT INTO chunks (
            id, document_id, chunk_index,
            content, page_number, embedding, embedding_model
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        chunk_id, document_id, chunk_index,
        content, page_number, embedding, embedding_model,
    ))


def add_chunks(
    document_id: str,
    chunks: list[dict],
    embeddings: list[bytes],
    document_status: tuple[int, int] | None = None,
) -> None:
    """Persist chunk metadata and embeddings in bounded multi-row inserts.

    A single transaction is used for the whole document. When supplied,
    document_status marks the upload processed atomically with its chunks.
    Multi-value INSERTs are bounded at 50 rows, then parameterized batch steps
    send the document writes through one Turso pipeline transaction.
    """
    if len(chunks) != len(embeddings):
        raise ValueError("Chunk and embedding counts must match.")
    if not chunks:
        return

    batch_size = 50
    row_sql = "(?, ?, ?, ?, ?, ?, ?)"
    with get_db() as conn:
        statements = []
        for start in range(0, len(chunks), batch_size):
            batch = chunks[start:start + batch_size]
            batch_embeddings = embeddings[start:start + batch_size]
            values = ",".join(row_sql for _ in batch)
            params = []
            for chunk, embedding in zip(batch, batch_embeddings):
                params.extend((
                    chunk["chunk_id"], document_id, chunk["chunk_index"],
                    chunk["content"], chunk.get("page_number"), embedding,
                    EMBEDDING_MODEL,
                ))
            statements.append((f"""
                INSERT INTO chunks (
                    id, document_id, chunk_index, content, page_number, embedding,
                    embedding_model
                ) VALUES {values}
            """, tuple(params)))
        if document_status is not None:
            total_pages, total_chunks = document_status
            statements.append(("""
                UPDATE documents
                SET status = 'processed', total_pages = ?, total_chunks = ?
                WHERE id = ?
            """, (total_pages, total_chunks, document_id)))
        rowcounts = execute_transaction_batch(conn, statements, commit=False)
        if document_status is not None and rowcounts[-1] != 1:
            # The outer DB context rolls the transaction back, including all
            # chunk writes, if the document row disappeared concurrently.
            raise ValueError("Document record was not available to mark as processed.")
    if document_status is not None:
        _invalidate_document_cache(document_id=document_id)


def get_embedding_migration_counts() -> dict[str, int]:
    """Count pending vectors without changing the schema or stored data."""
    with get_db() as conn:
        cursor = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunks'"
        )
        row = cursor.fetchone()
        if row is None:
            return {"total": 0, "ready": 0, "pending": 0}

        cursor = conn.execute("SELECT COUNT(*) FROM chunks")
        total = int(cursor.fetchone()[0])
        definition = (row[0] or "")
        if not re.search(r"\bembedding_model\b", definition, re.IGNORECASE):
            return {"total": total, "ready": 0, "pending": total}

        cursor = conn.execute("""
            SELECT COUNT(*) FROM chunks
            WHERE embedding_model IS NULL
               OR embedding_model != ?
               OR embedding IS NULL
               OR length(embedding) != ?
        """, (EMBEDDING_MODEL, EMBEDDING_BYTES))
        pending = int(cursor.fetchone()[0])
        return {"total": total, "ready": total - pending, "pending": pending}


def get_max_chunk_rowid() -> int:
    """Return a high-water mark so a migration run has a finite work set."""
    row = fetch_one("SELECT COALESCE(MAX(rowid), 0) AS max_rowid FROM chunks")
    return int(row["max_rowid"] or 0)


def get_chunks_needing_embeddings(
    limit: int = 64,
    after_rowid: int = 0,
    through_rowid: int | None = None,
) -> list[dict]:
    """Read a bounded, stable window of chunks needing active-model vectors."""
    upper_bound = through_rowid if through_rowid is not None else 9223372036854775807
    return fetch_all("""
        SELECT rowid AS _rowid, id, content FROM chunks
        WHERE rowid > ? AND rowid <= ?
          AND (embedding_model IS NULL OR embedding_model != ?
               OR embedding IS NULL OR length(embedding) != ?)
        ORDER BY rowid
        LIMIT ?
    """, (after_rowid, upper_bound, EMBEDDING_MODEL, EMBEDDING_BYTES, limit))


def update_chunk_embeddings(updates: list[tuple[str, bytes]]) -> int:
    """Store one completed Gemini batch with the matching model tag."""
    if not updates:
        return 0
    with get_db() as conn:
        results = execute_transaction_batch(conn, [
            ("""UPDATE chunks
                SET embedding = ?, embedding_model = ?
                WHERE id = ?""",
             (embedding, EMBEDDING_MODEL, chunk_id))
            for chunk_id, embedding in updates
        ])
        return sum(results)


def get_document_chunks(document_id: str):
    return fetch_all("""
        SELECT * FROM chunks
        WHERE document_id = ?
        ORDER BY chunk_index
    """, (document_id,))


def get_chunks_for_documents(document_ids: list[str]):
    if not document_ids:
        return []

    placeholders = ",".join("?" for _ in document_ids)

    return fetch_all(f"""
        SELECT chunks.*, documents.filename
        FROM chunks
        JOIN documents ON documents.id = chunks.document_id
        WHERE chunks.document_id IN ({placeholders})
        ORDER BY documents.filename, chunks.chunk_index
    """, tuple(document_ids))


# Messages

def add_message(
    message_id: str,
    conversation_id: str,
    role: str,
    content: str,
    sources: list[dict] | None = None,
):
    with get_db() as conn:
        execute_transaction_batch(conn, [
            ("""
            INSERT INTO messages (
                id, conversation_id, role, content, sources
            )
            VALUES (?, ?, ?, ?, ?)
        """, (
            message_id,
            conversation_id,
            role,
            content,
            json.dumps(sources or []),
            )),
            ("""
            UPDATE conversations
            SET updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """, (conversation_id,)),
        ])


def get_messages(conversation_id: str):
    messages = fetch_all("""
        SELECT * FROM messages
        WHERE conversation_id = ?
        ORDER BY created_at ASC, rowid ASC
    """, (conversation_id,))

    for message in messages:
        try:
            message["sources"] = json.loads(message["sources"])
        except (TypeError, json.JSONDecodeError):
            message["sources"] = []

    return messages
