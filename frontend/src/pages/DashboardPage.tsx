import type { ConversationSummary, UploadedDocument, User } from '../types';

interface Props {
  user: User;
  documents: UploadedDocument[];
  docsBusy: boolean;
  documentsError: string;
  history: ConversationSummary[];
  historyLoading: boolean;
  historyError: string;
  uploading: boolean;
  onUploadClick: () => void;
  onNewChat: () => void;
  onOpenDocument: (doc: UploadedDocument) => void;
  onOpenConversation: (id: string) => void;
  onViewAllDocuments: () => void;
  onViewAllHistory: () => void;
  formatDate: (value?: string | null) => string;
}

export default function DashboardPage({
  user,
  documents,
  docsBusy,
  documentsError,
  history,
  historyLoading,
  historyError,
  uploading,
  onUploadClick,
  onNewChat,
  onOpenDocument,
  onOpenConversation,
  onViewAllDocuments,
  onViewAllHistory,
  formatDate,
}: Props) {
  const readyCount = documents.filter((doc) => doc.status === 'processed').length;

  return (
    <section className="page-content dashboard-page">
      <div className="page-title-row">
        <div>
          <span className="eyebrow">OVERVIEW</span>
          <h1>Welcome back, {user.name.split(' ')[0]}</h1>
          <p>Your documents and recent conversations at a glance.</p>
        </div>
        <div className="page-actions">
          <button className="secondary-action" onClick={onNewChat}>
            ＋ New chat
          </button>
          <button className="primary-action" onClick={onUploadClick} disabled={uploading}>
            {uploading ? 'Uploading…' : '↑ Upload document'}
          </button>
        </div>
      </div>

      <div className="stats-strip">
        <div className="stat-card">
          <span className="stat-label">Documents</span>
          <strong className="stat-value">{documents.length}</strong>
          <small>{readyCount} ready for chat</small>
        </div>
        <div className="stat-card">
          <span className="stat-label">Conversations</span>
          <strong className="stat-value">{history.length}</strong>
          <small>Saved with citations</small>
        </div>
        <div className="stat-card">
          <span className="stat-label">Supported files</span>
          <strong className="stat-value">10 MB</strong>
          <small>PDF (incl. scanned), DOCX, TXT</small>
        </div>
      </div>

      <div className="overview-grid">
        <section className="overview-section">
          <div className="section-heading">
            <div>
              <h2>Recent documents</h2>
              <p>Open a document to continue its chat.</p>
            </div>
            <button className="text-action" onClick={onViewAllDocuments}>
              All documents →
            </button>
          </div>
          {documentsError ? (
            <p className="form-error" role="alert">{documentsError}</p>
          ) : docsBusy ? (
            <div className="skeleton-list" aria-busy="true" aria-label="Loading documents">
              <div className="skeleton-row" />
              <div className="skeleton-row" />
              <div className="skeleton-row" />
            </div>
          ) : documents.length ? (
            <div className="overview-list">
              {documents.slice(0, 5).map((doc) => (
                <button
                  className="overview-row"
                  key={doc.id}
                  onClick={() => onOpenDocument(doc)}
                  disabled={doc.status !== 'processed'}
                >
                  <span className="file-badge">{doc.file_type.toUpperCase()}</span>
                  <span>
                    <b>{doc.filename}</b>
                    <small>
                      {doc.status === 'processed'
                        ? `${doc.total_pages ? `${doc.total_pages} pages` : 'Text document'} · ${formatDate(doc.created_at)}`
                        : doc.status}
                    </small>
                  </span>
                  <span className="card-arrow">→</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="empty-card">
              <b>No documents yet</b>
              <p>Upload a PDF, DOCX, or TXT file to start asking questions.</p>
              <button className="secondary-action" onClick={onUploadClick}>
                Upload document
              </button>
            </div>
          )}
        </section>

        <section className="overview-section">
          <div className="section-heading">
            <div>
              <h2>Recent conversations</h2>
              <p>Pick up where you left off.</p>
            </div>
            <button className="text-action" onClick={onViewAllHistory}>
              All chats →
            </button>
          </div>
          {historyError ? (
            <p className="form-error" role="alert">{historyError}</p>
          ) : historyLoading && !history.length ? (
            <div className="skeleton-list" aria-busy="true" aria-label="Loading conversations">
              <div className="skeleton-row" />
              <div className="skeleton-row" />
              <div className="skeleton-row" />
            </div>
          ) : history.length ? (
            <div className="overview-list">
              {history.slice(0, 5).map((conversation) => (
                <button
                  className="overview-row"
                  key={conversation.id}
                  onClick={() => onOpenConversation(conversation.id)}
                >
                  <span className="conversation-icon">◷</span>
                  <span>
                    <b>{conversation.title}</b>
                    <small>
                      {conversation.message_count ?? 0} messages · {formatDate(conversation.updated_at || conversation.created_at)}
                    </small>
                  </span>
                  <span className="card-arrow">→</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="empty-card">
              <b>No conversations yet</b>
              <p>Select a document and ask your first question.</p>
              <button className="secondary-action" onClick={onNewChat}>
                Start a chat
              </button>
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
