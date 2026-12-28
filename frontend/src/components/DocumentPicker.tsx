import { useEffect, useRef, useState } from 'react';
import { FileIcon } from './Icons';
import type { ID, UploadedDocument } from '../types';

interface Props {
  documents: UploadedDocument[];
  selectedDocumentId: ID | null;
  selectedDocName?: string;
  onSelect: (doc: UploadedDocument) => void;
  onUploadClick: () => void;
}

export default function DocumentPicker({
  documents,
  selectedDocumentId,
  selectedDocName,
  onSelect,
  onUploadClick,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutsideClick = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutsideClick);
    return () => document.removeEventListener('mousedown', onOutsideClick);
  }, [open]);

  const processed = documents.filter((doc) => doc.status === 'processed');
  const filtered = processed.filter((doc) =>
    doc.filename.toLowerCase().includes(search.trim().toLowerCase())
  );

  return (
    <div className="doc-picker" ref={ref}>
      <button
        type="button"
        className="doc-picker-trigger"
        onClick={() => {
          setOpen((prev) => !prev);
          setSearch('');
        }}
        aria-expanded={open}
        aria-haspopup="listbox"
      >
        <FileIcon />
        <span>{selectedDocName ?? 'Select document'}</span>
        <small aria-hidden="true">▾</small>
      </button>

      {open && (
        <div className="doc-picker-popover" role="dialog" aria-label="Choose a document">
          <input
            type="search"
            className="doc-picker-search"
            placeholder="Search your documents…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            autoFocus
          />
          <div className="doc-picker-list" role="listbox">
            {filtered.length ? (
              filtered.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  role="option"
                  aria-selected={doc.id === selectedDocumentId}
                  className={`doc-picker-item ${doc.id === selectedDocumentId ? 'selected' : ''}`}
                  onClick={() => {
                    onSelect(doc);
                    setOpen(false);
                  }}
                >
                  <span className="file-badge">{doc.file_type.toUpperCase()}</span>
                  <span className="doc-picker-name">{doc.filename}</span>
                </button>
              ))
            ) : (
              <div className="doc-picker-empty">
                {processed.length ? 'No matching documents.' : 'No documents uploaded yet.'}
              </div>
            )}
          </div>
          <div className="doc-picker-footer">
            <button
              type="button"
              className="text-action"
              onClick={() => {
                setOpen(false);
                onUploadClick();
              }}
            >
              ＋ Upload new document
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
