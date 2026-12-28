import { useState } from 'react';
import type { ConversationSummary } from '../types';

interface Props {
  history: ConversationSummary[];
  historyLoading: boolean;
  historyError: string;
  onNewChat: () => void;
  onOpenConversation: (id: string) => void;
  onRequestDelete: (item: ConversationSummary) => void;
  formatDate: (value?: string | null) => string;
}

export default function HistoryPage({
  history,
  historyLoading,
  historyError,
  onNewChat,
  onOpenConversation,
  onRequestDelete,
  formatDate,
}: Props) {
  const [search, setSearch] = useState('');
  const filtered = history.filter((item) =>
    item.title.toLowerCase().includes(search.trim().toLowerCase())
  );

  return (
    <section className="page-content">
      <div className="page-title-row">
        <div>
          <span className="eyebrow">YOUR WORK</span>
          <h1>Chat history</h1>
          <p>All your document conversations in one place.</p>
        </div>
        <button className="primary-action" onClick={onNewChat}>
          ＋ New chat
        </button>
      </div>

      {history.length > 0 && (
        <div className="filter-bar">
          <input
            type="search"
            className="search-input"
            placeholder="Search conversations…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search conversations"
          />
        </div>
      )}

      {historyError && (
        <p className="form-error" role="alert">{historyError}</p>
      )}

      {historyLoading && !history.length ? (
        <div className="skeleton-list" aria-busy="true" aria-label="Loading conversations">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : filtered.length ? (
        <div className="history-list">
          {filtered.map((item) => (
            <div className="history-row-wrap" key={item.id}>
              <button className="history-row" onClick={() => onOpenConversation(item.id)}>
                <span className="conversation-icon">◷</span>
                <span className="history-meta">
                  <b>{item.title}</b>
                  <small>
                    {item.message_count ?? 0} messages · {formatDate(item.updated_at || item.created_at)}
                  </small>
                </span>
                <span className="row-count">{item.document_count ?? 0} docs</span>
                <span className="card-arrow">→</span>
              </button>
              <button
                className="history-delete"
                aria-label={`Delete ${item.title}`}
                title="Delete conversation"
                onClick={() => onRequestDelete(item)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : (
        !historyError && (
          <div className="empty-card">
            <b>{history.length ? 'No matching conversations' : 'No conversations yet'}</b>
            <p>
              {history.length
                ? 'Try another search term.'
                : 'Start a chat about any document to see it here.'}
            </p>
            {!history.length && (
              <button className="primary-action" onClick={onNewChat}>
                Start a chat
              </button>
            )}
          </div>
        )
      )}
    </section>
  );
}
