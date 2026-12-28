import ChatInput from './ChatInput';
import ChatWindow from './ChatWindow';
import DocumentPicker from './DocumentPicker';
import ExportMenu from './ExportMenu';
import { FileIcon } from './Icons';
import SuggestionChips from './SuggestionChips';
import type { ChatApi } from '../hooks/useChat';
import type { ExportFormat, UploadedDocument } from '../types';

interface Props {
  chat: ChatApi;
  title: string;
  documents: UploadedDocument[];
  exportBusy: boolean;
  onUploadClick: () => void;
  onExport: (format: ExportFormat) => void;
}

export default function ChatPage({
  chat,
  title,
  documents,
  exportBusy,
  onUploadClick,
  onExport,
}: Props) {
  const hasMessages = chat.messages.length > 0;
  const selectedDoc =
    documents.find((doc) => doc.id === chat.selectedDocumentId && doc.status === 'processed') ??
    chat.docs.find((doc) => doc.id === chat.selectedDocumentId);
  const selectedDocName = selectedDoc?.filename;

  return (
    <div className="chat-page">
      <div className="chat-toolbar">
        <DocumentPicker
          documents={documents}
          selectedDocumentId={chat.selectedDocumentId}
          selectedDocName={selectedDocName}
          onSelect={(doc) =>
            chat.selectDocument({
              id: doc.id,
              filename: doc.filename,
              pages: doc.total_pages,
            })
          }
          onUploadClick={onUploadClick}
        />
        {chat.conversationId && hasMessages && (
          <ExportMenu compact onExport={onExport} disabled={exportBusy} />
        )}
      </div>

      {hasMessages ? (
        <ChatWindow messages={chat.messages} title={title} />
      ) : (
        <div className="chat-welcome">
          {chat.uploading ? (
            <div className="chat-uploading-state" role="status" aria-live="polite">
              <span className="inline-spinner large" aria-hidden="true" />
              <h2>Uploading &amp; indexing document…</h2>
              <p>Extracting text and preparing your document for questions.</p>
            </div>
          ) : selectedDocName ? (
            <>
              <div className="chat-orb"><FileIcon /></div>
              <h2>Ask about {selectedDocName}</h2>
              <p>Ask anything grounded in this document, or pick a suggested question below.</p>
              {chat.docs.length > 0 && (
                <SuggestionChips
                  items={chat.suggestions.slice(0, 4)}
                  onPick={(question) => void chat.send(question)}
                />
              )}
            </>
          ) : (
            <>
              <div className="chat-orb"><FileIcon /></div>
              <h2>Attach a document to start chatting</h2>
              <p>Upload a PDF, DOCX, or TXT file (up to 10 MB), or choose one from the selector above.</p>
              <div className="welcome-actions">
                <button
                  className="primary-action"
                  onClick={onUploadClick}
                  disabled={chat.uploading}
                >
                  ＋ Upload document
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="chat-input-wrap">
        {hasMessages && !chat.streaming && (
          <SuggestionChips
            items={chat.suggestions.slice(0, 4)}
            onPick={(question) => void chat.send(question)}
          />
        )}
        <ChatInput
          streaming={chat.streaming}
          uploading={chat.uploading}
          canSend={!!chat.selectedDocumentId}
          onSend={(message) => void chat.send(message)}
          onStop={chat.stop}
          onAttach={onUploadClick}
        />
        <p className="footer-note">Answers use the selected document only.</p>
      </div>
    </div>
  );
}
