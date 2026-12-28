
import os
import re
import uuid
from pathlib import Path
from typing import Any

import pymupdf as fitz
from docx import Document as DocxDocument


SUPPORTED_EXTENSIONS = {".pdf", ".docx", ".txt"}


def _max_file_size_bytes() -> int:
    raw = os.getenv("MAX_UPLOAD_FILE_SIZE_MB", "").strip()
    if raw:
        try:
            mb = int(raw)
            if mb > 0:
                return mb * 1024 * 1024
        except ValueError:
            pass
    return 10 * 1024 * 1024


MAX_FILE_SIZE = _max_file_size_bytes()  # Default 10 MB; overridable via MAX_UPLOAD_FILE_SIZE_MB

DEFAULT_CHUNK_SIZE = 1000
DEFAULT_CHUNK_OVERLAP = 200


class DocumentProcessingError(Exception):
    """Raised when a document cannot be processed."""


def validate_file(
    filename: str,
    file_size: int,
) -> tuple[bool, str]:
    if not filename or not filename.strip():
        return False, "Filename is required."

    extension = Path(filename).suffix.lower()

    if extension not in SUPPORTED_EXTENSIONS:
        return False, (
            f"Unsupported file format: {extension}. "
            "Supported formats: PDF, DOCX, TXT."
        )

    if file_size <= 0:
        return False, "File is empty."

    if file_size > MAX_FILE_SIZE:
        max_mb = max(1, round(MAX_FILE_SIZE / (1024 * 1024)))
        return False, f"File exceeds the maximum size of {max_mb} MB."

    return True, "File is valid."


def clean_text(text: str) -> str:
    if not text:
        return ""

    text = text.replace("\x00", " ")
    text = text.replace("\r\n", "\n")
    text = text.replace("\r", "\n")

    # Normalize excessive whitespace without removing paragraphs.
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n[ \t]+", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)

    return text.strip()


def _ocr_pdf_pages_with_gemini(page_images: list[tuple[int, bytes]]) -> dict[int, str]:
    """Extract text from scanned PDF page PNGs using Gemini multimodal API."""
    if not page_images:
        return {}
    api_key = os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY")
    if not api_key:
        return {}

    try:
        from google import genai
        from google.genai import types
    except ImportError:
        return {}

    model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"
    extracted: dict[int, str] = {}
    client = genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(timeout=25_000),
    )
    try:
        # Process up to 12 scanned pages so serverless execution stays within limits.
        for page_number, png_bytes in page_images[:12]:
            try:
                response = client.models.generate_content(
                    model=model,
                    contents=[
                        types.Part.from_bytes(data=png_bytes, mime_type="image/png"),
                        (
                            "Extract all readable text, tables, headings, and values from this document page "
                            "accurately as plain text. Do not add commentary or summarize."
                        ),
                    ],
                )
                text = clean_text(getattr(response, "text", "") or "")
                if text:
                    extracted[page_number] = text
            except Exception:
                continue
    finally:
        client.close()
    return extracted


def extract_pdf(file_path: str | Path) -> list[dict[str, Any]]:
    pages_by_number: dict[int, str] = {}
    scanned_candidates: list[tuple[int, bytes]] = []

    try:
        with fitz.open(str(file_path)) as pdf:
            if pdf.is_encrypted:
                raise DocumentProcessingError(
                    "Password-protected PDFs are not supported."
                )

            for page_index, page in enumerate(pdf):
                page_number = page_index + 1
                text = clean_text(page.get_text("text"))

                if text:
                    pages_by_number[page_number] = text
                elif len(scanned_candidates) < 12:
                    # Render image-only / scanned page for Gemini OCR fallback.
                    pix = page.get_pixmap(dpi=150)
                    scanned_candidates.append((page_number, pix.tobytes("png")))

    except DocumentProcessingError:
        raise
    except Exception as exc:
        raise DocumentProcessingError(
            "Unable to read this PDF file. Please check that it is valid and not corrupted."
        ) from exc

    if scanned_candidates and not pages_by_number:
        ocr_pages = _ocr_pdf_pages_with_gemini(scanned_candidates)
        pages_by_number.update(ocr_pages)

    pages = [
        {"page_number": num, "text": pages_by_number[num]}
        for num in sorted(pages_by_number)
    ]

    if not pages:
        raise DocumentProcessingError(
            "No readable text found in this PDF. Please upload a clearer document."
        )

    return pages


def extract_docx(file_path: str | Path) -> list[dict[str, Any]]:
    try:
        document = DocxDocument(str(file_path))

        content = []

        for paragraph in document.paragraphs:
            text = clean_text(paragraph.text)

            if text:
                content.append(text)

        # Extract table content too.
        for table in document.tables:
            for row in table.rows:
                cells = [
                    clean_text(cell.text)
                    for cell in row.cells
                ]

                cells = [cell for cell in cells if cell]

                if cells:
                    content.append(" | ".join(cells))

        full_text = "\n\n".join(content)

        if not full_text:
            raise DocumentProcessingError(
                "No readable text found in DOCX."
            )

        return [{
            "page_number": None,
            "text": full_text,
        }]

    except DocumentProcessingError:
        raise
    except Exception as exc:
        raise DocumentProcessingError(
            "Unable to read this DOCX file. Please check that it is valid and not corrupted."
        ) from exc


def extract_txt(file_path: str | Path) -> list[dict[str, Any]]:
    encodings = ["utf-8-sig", "utf-8", "cp1252", "latin-1"]

    for encoding in encodings:
        try:
            text = Path(file_path).read_text(encoding=encoding)
            text = clean_text(text)

            if not text:
                raise DocumentProcessingError(
                    "Text file is empty."
                )

            return [{
                "page_number": None,
                "text": text,
            }]

        except UnicodeDecodeError:
            continue
        except DocumentProcessingError:
            raise
        except Exception as exc:
            raise DocumentProcessingError(
                "Unable to read this text file. Please try another file."
            ) from exc

    raise DocumentProcessingError(
        "Unable to decode text file."
    )


def extract_document(file_path: str | Path) -> dict[str, Any]:
    path = Path(file_path)

    if not path.exists() or not path.is_file():
        raise DocumentProcessingError(
            "Document file does not exist."
        )

    extension = path.suffix.lower()

    if extension == ".pdf":
        pages = extract_pdf(path)

    elif extension == ".docx":
        pages = extract_docx(path)

    elif extension == ".txt":
        pages = extract_txt(path)

    else:
        raise DocumentProcessingError(
            f"Unsupported document format: {extension}"
        )

    return {
        "document_id": str(uuid.uuid4()),
        "filename": path.name,
        "file_type": extension.lstrip("."),
        "total_pages": len(pages) if extension == ".pdf" else 0,
        "total_characters": sum(
            len(page["text"]) for page in pages
        ),
        "pages": pages,
    }


def split_text_into_chunks(
    text: str,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    chunk_overlap: int = DEFAULT_CHUNK_OVERLAP,
) -> list[str]:

    if chunk_size <= 0:
        raise ValueError("chunk_size must be greater than zero.")

    if chunk_overlap < 0 or chunk_overlap >= chunk_size:
        raise ValueError(
            "chunk_overlap must be non-negative "
            "and smaller than chunk_size."
        )

    text = clean_text(text)

    if not text:
        return []

    chunks = []
    start = 0
    text_length = len(text)

    while start < text_length:
        end = min(start + chunk_size, text_length)

        # Prefer splitting at a sentence or paragraph boundary.
        if end < text_length:
            search_start = start + int(chunk_size * 0.7)

            boundary = max(
                text.rfind("\n\n", search_start, end),
                text.rfind(". ", search_start, end),
                text.rfind("! ", search_start, end),
                text.rfind("? ", search_start, end),
            )

            if boundary > start:
                end = boundary + 1

        chunk = text[start:end].strip()

        if chunk:
            chunks.append(chunk)

        if end >= text_length:
            break

        next_start = max(start + 1, end - chunk_overlap)

        # Avoid starting the next chunk in the middle of a word.
        while (
            next_start < end
            and text[next_start].isalnum()
            and text[next_start - 1].isalnum()
        ):
            next_start += 1

        start = next_start

    return chunks


def create_document_chunks(
    pages: list[dict[str, Any]],
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    chunk_overlap: int = DEFAULT_CHUNK_OVERLAP,
) -> list[dict[str, Any]]:

    results = []

    for page in pages:
        page_chunks = split_text_into_chunks(
            page["text"],
            chunk_size,
            chunk_overlap,
        )

        for chunk_index, chunk_text in enumerate(page_chunks):
            results.append({
                "chunk_id": str(uuid.uuid4()),
                "chunk_index": len(results),
                "page_number": page.get("page_number"),
                "content": chunk_text,
            })

    return results


def process_document(file_path: str | Path) -> dict[str, Any]:
    extracted = extract_document(file_path)

    chunks = create_document_chunks(
        extracted["pages"]
    )

    if not chunks:
        raise DocumentProcessingError(
            "Document could not produce searchable text chunks."
        )

    extracted["chunks"] = chunks
    extracted["total_chunks"] = len(chunks)

    return extracted
