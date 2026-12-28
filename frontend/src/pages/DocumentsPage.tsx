import { useState } from 'react';
import type { UploadedDocument } from '../types';

interface Props {
  documents: UploadedDocument[];
  docsBusy: boolean;
  documentsError: string;
  uploading: boolean;
  onUploadClick: () => void;
  onDropFiles: (files: File[]) => void;
  onOpenDocument: (doc: UploadedDocument) => void;
  onRequestDelete: (doc: UploadedDocument) => void;
  formatDate: (value?: string | null) => string;
  formatSize: (bytes: number) => string;
}

export default function DocumentsPage({
  documents,
  docsBusy,
  documentsError,
  uploading,
  onUploadClick,
  onDropFiles,
  onOpenDocument,
  onRequestDelete,
  formatDate,
  formatSize,
}: Props) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'pdf' | 'docx' | 'txt'>('all');
  const [dragActive, setDragActive] = useState(false);

  const filtered = documents.filter((doc) => {
    const matchesType = typeFilter === 'all' || doc.file_type.toLowerCase() === typeFilter;
    const matchesQuery = doc.filename.toLowerCase().includes(search.trim().toLowerCase());
    return matchesType && matchesQuery;
  });

  return (
    <section className="page-content">
      <div className="page-title-row">
        <div>
          <span className="eyebrow">YOUR LIBRARY</span>
          <h1>Documents</h1>
          <p>Upload PDF, DOCX, or TXT files (up to 10 MB, including scanned PDFs).</p>
        </div>
        <button className="primary-action" onClick={onUploadClick} disabled={uploading}>
          {uploading ? 'Uploading…' : '＋ Upload document'}
        </button>
      </div>

      <button
        type="button"
        className={`drop-zone library-drop-zone ${dragActive ? 'drag-active' : ''}`}
        disabled={uploading}
        onClick={onUploadClick}
        onDragOver={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          const dropped = Array.from(event.dataTransfer.files ?? []);
          if (dropped.length) onDropFiles(dropped);
        }}
      >
        <span className="upload-symbol" aria-hidden="true">
          {uploading ? '…' : '↑'}
        </span>
        <b>{uploading ? 'Processing your document…' : 'Drop files here or click to upload'}</b>
        <small>Supports PDF, DOCX, and TXT · Up to 10 MB</small>
      </button>

      {documents.length > 0 && (
        <div className="filter-bar">
          <input
            type="search"
            className="search-input"
            placeholder="Search documents by name…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search documents"
          />
          <div className="filter-pills" role="group" aria-label="Filter by file type">
            {(['all', 'pdf', 'docx', 'txt'] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                className={`filter-pill ${typeFilter === kind ? 'active' : ''}`}
                onClick={() => setTypeFilter(kind)}
              >
                {kind === 'all' ? 'All' : kind.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
      )}

      {documentsError && (
        <p className="form-error" role="alert">{documentsError}</p>
      )}

      {docsBusy && !documents.length ? (
        <div className="skeleton-list" aria-busy="true" aria-label="Loading documents">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : filtered.length ? (
        <div className="library-list">
          {filtered.map((doc) => (
            <div className="library-row" key={doc.id}>
              <span className="file-badge">{doc.file_type.toUpperCase().slice(0, 4)}</span>
              <span className="library-meta">
                <b>{doc.filename}</b>
                <small>
                  {doc.file_size ? formatSize(doc.file_size) : '—'} · {formatDate(doc.created_at)} ·{' '}
                  <span className={`status-pill ${doc.status}`}>{doc.status}</span>
                </small>
              </span>
              <button
                className="secondary-action"
                onClick={() => onOpenDocument(doc)}
                disabled={doc.status !== 'processed'}
              >
                Chat
              </button>
              <button
                className="delete-action"
                onClick={() => onRequestDelete(doc)}
                aria-label={`Delete ${doc.filename}`}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : (
        !docsBusy &&
        !documentsError && (
          <div className="quiet-empty">
            {documents.length
              ? 'No documents match your filter.'
              : 'Your library is empty. Upload a file above to get started.'}
          </div>
        )
      )}
    </section>
  );
}
