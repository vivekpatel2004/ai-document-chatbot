import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import ChatInput from './components/ChatInput';
import ChatWindow from './components/ChatWindow';
import ConfirmDialog from './components/ConfirmDialog';
import type { Confirmation } from './components/ConfirmDialog';
import { MenuIcon, FileIcon } from './components/Icons';
import SuggestionChips from './components/SuggestionChips';
import AuthPage from './pages/AuthPage';
import { useChat } from './hooks/useChat';
import WorkspaceSidebar from './components/WorkspaceSidebar';
import ExportMenu from './components/ExportMenu';
import {
  deleteDocument,
  downloadExport,
  fetchAllDocuments,
  fetchCurrentUser,
  getErrorMessage,
  getToken,
  login,
  logout,
  setToken,
  setUnauthorizedHandler,
  signup,
} from './services/api';
import type { ExportFormat, UploadedDocument, User } from './types';

type Page = 'dashboard' | 'chat' | 'documents' | 'history' | 'settings';

export default function App() {
  const chat = useChat();
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authBusy, setAuthBusy] = useState(false);
  const [authStatus, setAuthStatus] = useState('');
  const [authError, setAuthError] = useState('');
  const [page, setPage] = useState<Page>('chat');
  const [drawer, setDrawer] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('docchat-theme') === 'light' ? 'light' : 'dark');
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [docsBusy, setDocsBusy] = useState(true);
  const [documentsError, setDocumentsError] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const pickerRef = useRef<HTMLInputElement>(null);
  const workspaceToken = useRef(0);
  const documentsRequestToken = useRef(0);
  const authSubmitInFlight = useRef(false);
  const authAbortRef = useRef<AbortController | null>(null);

  const title = chat.history.find((item) => item.id === chat.conversationId)?.title ?? (chat.docs[0]?.filename ? `Chat about ${chat.docs[0].filename}` : 'New chat');
  const hasMessages = chat.messages.length > 0;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('docchat-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!notice) return;
    const duration = notice.kind === 'error' ? 7000 : 4500;
    const timer = window.setTimeout(() => setNotice(null), duration);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    setUnauthorizedHandler((message) => {
      workspaceToken.current += 1;
      documentsRequestToken.current += 1;
      chat.resetWorkspace();
      setUser(null);
      setDocuments([]);
      setDocumentsError('');
      setDocsBusy(false);
      setNotice(null);
      setAuthMode('login');
      setAuthError(message);
      setPage('chat');
    });
    return () => setUnauthorizedHandler(null);
  }, [chat.resetWorkspace]);

  useEffect(() => {
    if (!getToken()) { setAuthChecked(true); return; }
    fetchCurrentUser()
      .then(setUser)
      .catch(() => setToken(null))
      .finally(() => setAuthChecked(true));
  }, []);

  const loadDocuments = useCallback(async () => {
    const requestToken = ++documentsRequestToken.current;
    const ownerToken = workspaceToken.current;
    setDocsBusy(true);
    setDocumentsError('');
    try {
      const result = await fetchAllDocuments();
      if (requestToken === documentsRequestToken.current && ownerToken === workspaceToken.current) setDocuments(result);
    } catch (error) {
      if (requestToken === documentsRequestToken.current && ownerToken === workspaceToken.current) setDocumentsError(getErrorMessage(error));
    } finally {
      if (requestToken === documentsRequestToken.current && ownerToken === workspaceToken.current) setDocsBusy(false);
    }
  }, []);

  const { refreshHistory } = chat;

  useEffect(() => {
    if (user) void refreshHistory();
  }, [user, refreshHistory]);

  useEffect(() => {
    if (user) void loadDocuments();
  }, [user, loadDocuments]);

  useEffect(() => {
    return () => {
      authAbortRef.current?.abort();
    };
  }, []);

  const handleAuth = async (event: FormEvent) => {
    event.preventDefault();
    if (authSubmitInFlight.current) return;

    authSubmitInFlight.current = true;
    const controller = new AbortController();
    authAbortRef.current = controller;

    setAuthError('');
    setAuthBusy(true);
    setAuthStatus(authMode === 'signup' ? 'Creating your account…' : 'Signing in…');

    const options = {
      signal: controller.signal,
      onWaiting: () => {
        if (!controller.signal.aborted) {
          setAuthStatus('Connecting… Please wait a moment.');
        }
      },
    };

    try {
      const signedIn = authMode === 'signup'
        ? await signup(authName, authEmail, authPassword, options)
        : await login(authEmail, authPassword, options);
      if (!controller.signal.aborted) {
        setUser(signedIn);
        setPage('dashboard');
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = getErrorMessage(error);
        if (message) setAuthError(message);
      }
    } finally {
      if (authAbortRef.current === controller) {
        authAbortRef.current = null;
      }
      authSubmitInFlight.current = false;
      setAuthBusy(false);
      setAuthStatus('');
    }
  };

  const signOut = () => {
    workspaceToken.current += 1;
    documentsRequestToken.current += 1;
    chat.resetWorkspace();
    setUser(null);
    setDocuments([]);
    setDocumentsError('');
    setDocsBusy(false);
    setNotice(null);
    setAuthMode('login');
    setAuthError('');
    setPage('chat');
    void logout();
  };

  const handleUpload = async (files: File[]) => {
    const ownerToken = workspaceToken.current;
    setNotice(null);
    const result = await chat.upload(files);
    if (ownerToken !== workspaceToken.current) return;
    await loadDocuments();
    if (ownerToken !== workspaceToken.current) return;
    if (result.errors.length) {
      setNotice({ kind: 'error', message: `${result.errors[0].filename}: ${result.errors[0].error}` });
    } else if (result.uploaded) {
      setNotice({
        kind: 'success',
        message: result.uploaded === 1
          ? 'Document uploaded successfully.'
          : `${result.uploaded} documents uploaded successfully.`,
      });
    } else {
      setNotice({ kind: 'error', message: 'No document could be uploaded. Please try again.' });
    }
  };

  const exportChat = async (format: ExportFormat) => {
    if (!chat.conversationId) return;
    setExportBusy(true);
    setNotice(null);
    try {
      await downloadExport(format, chat.conversationId);
      setNotice({ kind: 'success', message: `${format.toUpperCase()} downloaded successfully.` });
    } catch (error) {
      setNotice({ kind: 'error', message: getErrorMessage(error) });
    } finally {
      setExportBusy(false);
    }
  };

  const removeDocument = async (document: UploadedDocument) => {
    try { await deleteDocument(document.id); chat.forgetDoc(document.id); await loadDocuments(); setNotice({ kind: 'success', message: 'Document deleted.' }); }
    catch (error) { setNotice({ kind: 'error', message: getErrorMessage(error) }); }
  };

  if (!authChecked) return <div className="boot-screen"><div className="brand-mark"><FileIcon /></div><span>Preparing your workspace…</span></div>;

  if (!user) return <AuthPage mode={authMode} setMode={(mode) => { if (authBusy) return; setAuthMode(mode); setAuthError(''); }} name={authName} setName={setAuthName} email={authEmail} setEmail={setAuthEmail} password={authPassword} setPassword={setAuthPassword} error={authError} status={authStatus} busy={authBusy} onSubmit={handleAuth} />;

  const nav = (next: Page) => { setPage(next); setDrawer(false); };
  const openDocumentChat = (doc: UploadedDocument) => {
    chat.startDocumentChat({ id: doc.id, filename: doc.filename, pages: doc.total_pages });
    nav('chat');
  };

  const openHistoryConversation = (id: string) => {
    void chat.openConversation(id);
    nav('chat');
  };

  return <div className="app-shell">
    <WorkspaceSidebar page={page} user={user} open={drawer} history={chat.history} historyError={chat.historyError} historyLoading={chat.historyLoading} conversationId={chat.conversationId} onNavigate={nav} onNewChat={() => { chat.newChat(); nav('chat'); }} onOpenConversation={(id) => { void chat.openConversation(id); nav('chat'); }} onSignOut={() => void signOut()} />
    <main className="app-main">
      <header className="app-topbar"><button className="mobile-menu" onClick={() => setDrawer(true)} aria-label="Open navigation"><MenuIcon /></button><div className="breadcrumb"><span>AI Document Chatbot</span><b>/</b><strong>{page === 'chat' ? title : ({ dashboard: 'Overview', documents: 'Documents', history: 'Chat history', settings: 'Settings' } as Record<Page,string>)[page]}</strong></div><div className="topbar-tools"><button className="theme-toggle" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} title="Toggle theme"><span>{theme === 'dark' ? '☼' : '☾'}</span></button><button className="top-avatar" onClick={() => nav('settings')} aria-label="Account settings">{user.name.slice(0,1).toUpperCase()}</button></div></header>
      <input ref={pickerRef} type="file" hidden multiple accept=".pdf,.docx,.txt" onChange={(event) => { const files = Array.from(event.target.files ?? []); if (files.length) void handleUpload(files); event.target.value = ''; }} />
      {notice && <div className={`toast ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'} aria-live="polite">{notice.message}<button onClick={() => setNotice(null)} aria-label="Dismiss notification">×</button></div>}
      {page === 'dashboard' && <section className="page-content dashboard-page"><div className="page-title-row"><div><span className="eyebrow">OVERVIEW</span><h1>Your workspace</h1><p>Your documents and recent conversations.</p></div><button className="primary-action" onClick={() => pickerRef.current?.click()} disabled={chat.uploading}>{chat.uploading ? 'Uploading…' : '＋ Upload document'}</button></div>
        <div className="overview-grid">
          <section className="overview-section"><div className="section-heading"><div><h2>Recent documents</h2><p>Open a document to continue its chat.</p></div><button className="text-action" onClick={() => nav('documents')}>All documents →</button></div>
            {documentsError ? <p className="form-error" role="alert">{documentsError}</p> : docsBusy ? <div className="skeleton-list" aria-busy="true" aria-label="Loading documents"><div className="skeleton-row" /><div className="skeleton-row" /><div className="skeleton-row" /></div> : documents.length ? <div className="overview-list">{documents.slice(0,5).map((doc) => <button className="overview-row" key={doc.id} onClick={() => openDocumentChat(doc)} disabled={doc.status !== 'processed'}><span className="file-badge">{doc.file_type.toUpperCase()}</span><span><b>{doc.filename}</b><small>{doc.status === 'processed' ? `${doc.total_pages ? `${doc.total_pages} pages` : 'Text document'} · ${formatDate(doc.created_at)}` : doc.status}</small></span><span className="card-arrow">→</span></button>)}</div> : <div className="empty-card"><b>No documents yet</b><p>Upload a PDF, DOCX, or TXT file to start asking questions.</p><button className="secondary-action" onClick={() => pickerRef.current?.click()}>Upload document</button></div>}
          </section>
          <section className="overview-section"><div className="section-heading"><div><h2>Recent conversations</h2><p>Pick up where you left off.</p></div><button className="text-action" onClick={() => nav('history')}>All chats →</button></div>
            {chat.historyError ? <p className="form-error" role="alert">{chat.historyError}</p> : chat.historyLoading && !chat.history.length ? <div className="skeleton-list" aria-busy="true" aria-label="Loading conversations"><div className="skeleton-row" /><div className="skeleton-row" /><div className="skeleton-row" /></div> : chat.history.length ? <div className="overview-list">{chat.history.slice(0,5).map((conversation) => <button className="overview-row" key={conversation.id} onClick={() => openHistoryConversation(conversation.id)}><span className="conversation-icon">◷</span><span><b>{conversation.title}</b><small>{conversation.message_count ?? 0} messages · {formatDate(conversation.updated_at || conversation.created_at)}</small></span><span className="card-arrow">→</span></button>)}</div> : <div className="empty-card"><b>No conversations yet</b><p>Select a document and ask your first question.</p><button className="secondary-action" onClick={() => { chat.newChat(); nav('chat'); }}>Start a chat</button></div>}
          </section>
        </div>
      </section>}
      {page === 'documents' && <section className="page-content"><div className="page-title-row"><div><span className="eyebrow">YOUR LIBRARY</span><h1>Documents</h1><p>Upload PDF, DOCX, or TXT files and choose one to start chatting.</p></div><button className="primary-action" onClick={() => pickerRef.current?.click()} disabled={chat.uploading}>{chat.uploading ? 'Uploading…' : '＋ Upload document'}</button></div>
        <button
          type="button"
          className={`drop-zone library-drop-zone ${dragActive ? 'drag-active' : ''}`}
          disabled={chat.uploading}
          onClick={() => pickerRef.current?.click()}
          onDragOver={(event) => { event.preventDefault(); setDragActive(true); }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragActive(false);
            const dropped = Array.from(event.dataTransfer.files ?? []);
            if (dropped.length) void handleUpload(dropped);
          }}
        >
          <span className="upload-symbol" aria-hidden="true">{chat.uploading ? '…' : '↑'}</span>
          <b>{chat.uploading ? 'Processing your document…' : 'Drop files here or click to upload'}</b>
          <small>Supports PDF, DOCX, and TXT</small>
        </button>
        {documentsError && <p className="form-error" role="alert">{documentsError}</p>}
        {docsBusy && !documents.length ? <div className="skeleton-list" aria-busy="true" aria-label="Loading documents"><div className="skeleton-row" /><div className="skeleton-row" /><div className="skeleton-row" /></div> : documents.length ? <div className="library-list">{documents.map((doc) => <div className="library-row" key={doc.id}><span className="file-badge">{doc.file_type.toUpperCase().slice(0,4)}</span><span className="library-meta"><b>{doc.filename}</b><small>{doc.file_size ? formatSize(doc.file_size) : '—'} · {formatDate(doc.created_at)} · {doc.status}</small></span><button className="secondary-action" onClick={() => openDocumentChat(doc)} disabled={doc.status !== 'processed'}>Chat with document</button><button className="delete-action" onClick={() => setConfirmation({ title: 'Delete document?', description: `“${doc.filename}” and its searchable content will be deleted.`, actionLabel: 'Delete document', onConfirm: () => removeDocument(doc) })} aria-label={`Delete ${doc.filename}`}>×</button></div>)}</div> : !docsBusy && !documentsError && <div className="quiet-empty">Your library is empty. Upload a file above to get started.</div>}</section>}
      {page === 'history' && <section className="page-content"><div className="page-title-row"><div><span className="eyebrow">YOUR WORK</span><h1>Chat history</h1><p>All your document conversations in one place.</p></div><button className="secondary-action" onClick={() => { chat.newChat(); nav('chat'); }}>＋ New chat</button></div>{chat.historyError && <p className="form-error" role="alert">{chat.historyError}</p>}{chat.historyLoading && !chat.history.length ? <div className="skeleton-list" aria-busy="true" aria-label="Loading conversations"><div className="skeleton-row" /><div className="skeleton-row" /><div className="skeleton-row" /></div> : chat.history.length ? <div className="history-list">{chat.history.map((item) => <div className="history-row-wrap" key={item.id}><button className="history-row" onClick={() => openHistoryConversation(item.id)}><span className="conversation-icon">◷</span><span className="history-meta"><b>{item.title}</b><small>{item.message_count ?? 0} messages · {formatDate(item.updated_at || item.created_at)}</small></span><span className="row-count">{item.document_count ?? 0} docs</span><span className="card-arrow">→</span></button><button className="history-delete" aria-label={`Delete ${item.title}`} title="Delete conversation" onClick={() => setConfirmation({ title: 'Delete conversation?', description: `“${item.title}” and its messages will be deleted. Uploaded documents stay in your library.`, actionLabel: 'Delete conversation', onConfirm: async () => { await chat.deleteChat(item.id); await loadDocuments(); } })}>×</button></div>)}</div> : !chat.historyError && <div className="empty-card"><b>No conversations yet</b><p>Start a chat about any document to see it here.</p><button className="primary-action" onClick={() => { chat.newChat(); nav('chat'); }}>Start a chat</button></div>}</section>}
      {page === 'settings' && <section className="page-content"><div className="page-title-row"><div><span className="eyebrow">PREFERENCES</span><h1>Settings</h1><p>Manage your account and workspace appearance.</p></div></div><div className="settings-card"><div className="settings-section"><span className="settings-icon">◉</span><div><h2>Profile</h2><p>Your account information</p></div></div><div className="settings-fields"><label>Full name<input readOnly value={user.name} /></label><label>Email address<input readOnly value={user.email} /></label></div><div className="settings-section setting-divider"><span className="settings-icon">◐</span><div><h2>Appearance</h2><p>Choose how this application looks.</p></div></div><div className="appearance-row"><span><b>Theme</b><small>Your preference is saved in this browser.</small></span><div className="segmented"><button className={theme === 'light' ? 'selected' : ''} onClick={() => setTheme('light')}>☼ Light</button><button className={theme === 'dark' ? 'selected' : ''} onClick={() => setTheme('dark')}>☾ Dark</button></div></div><div className="settings-footer"><button className="danger-button" onClick={() => void signOut()}>Sign out</button></div></div></section>}
      {page === 'chat' && <div className="chat-page"><div className="chat-toolbar"><label className="chat-select-label"><span>Document</span><select className="document-select" aria-label="Select a document" value={chat.selectedDocumentId ?? ''} onChange={(event) => { const value = event.target.value; if (!value) { chat.newChat(); return; } const next = documents.find((doc) => doc.id === value); if (next) chat.selectDocument({ id: next.id, filename: next.filename, pages: next.total_pages }); }}><option value="">Select document</option>{documents.filter((doc) => doc.status === 'processed').map((doc) => <option key={doc.id} value={doc.id}>{doc.filename}</option>)}</select></label>{chat.conversationId && hasMessages && <ExportMenu compact onExport={(format) => void exportChat(format)} disabled={exportBusy} />}</div>
        {hasMessages ? <ChatWindow messages={chat.messages} title={title} /> : <div className="chat-welcome">
          {chat.uploading ? (
            <div className="chat-uploading-state" role="status" aria-live="polite">
              <span className="inline-spinner large" aria-hidden="true" />
              <h2>Uploading &amp; indexing document…</h2>
              <p>Preparing your file for questions. This only takes a few seconds.</p>
            </div>
          ) : chat.selectedDocumentId ? (
            <>
              <div className="chat-orb"><FileIcon /></div>
              <h2>Ask about {documents.find((doc) => doc.id === chat.selectedDocumentId)?.filename ?? chat.docs.find((doc) => doc.id === chat.selectedDocumentId)?.filename}</h2>
              <p>Ask anything grounded in this document, or pick a suggested question below.</p>
              {chat.docs.length > 0 && <SuggestionChips items={chat.suggestions.slice(0,4)} onPick={(question) => void chat.send(question)} />}
            </>
          ) : (
            <>
              <div className="chat-orb"><FileIcon /></div>
              <h2>Start a document chat</h2>
              <p>Upload a PDF, DOCX, or TXT file — or pick one from your library in one click.</p>
              <div className="welcome-actions">
                <button className="primary-action" onClick={() => pickerRef.current?.click()} disabled={chat.uploading}>＋ Upload document</button>
              </div>
              {documents.some((doc) => doc.status === 'processed') && (
                <div className="quick-docs">
                  <span className="eyebrow">OR CHOOSE FROM YOUR LIBRARY</span>
                  <div className="quick-docs-list">
                    {documents.filter((doc) => doc.status === 'processed').slice(0, 6).map((doc) => (
                      <button
                        key={doc.id}
                        className="quick-doc-chip"
                        onClick={() => chat.selectDocument({ id: doc.id, filename: doc.filename, pages: doc.total_pages })}
                      >
                        <span className="file-badge">{doc.file_type.toUpperCase()}</span>
                        <span>{doc.filename}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>}
        <div className="chat-input-wrap">{hasMessages && !chat.streaming && <SuggestionChips items={chat.suggestions.slice(0,4)} onPick={(question) => void chat.send(question)} />}<ChatInput streaming={chat.streaming} uploading={chat.uploading} canSend={!!chat.selectedDocumentId} onSend={(message) => void chat.send(message)} onStop={chat.stop} onAttach={() => pickerRef.current?.click()} /><p className="footer-note">Answers use the selected document only.</p></div>
      </div>}
    </main>
    <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />
  </div>;
}

function formatDate(value?: string | null) { if (!value) return 'Date unavailable'; const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Date unavailable' : new Intl.DateTimeFormat(undefined,{ month:'short', day:'numeric', year:'numeric' }).format(date); }
function formatSize(bytes: number) { return bytes < 1024*1024 ? `${Math.max(1,Math.round(bytes/1024))} KB` : `${(bytes/(1024*1024)).toFixed(1)} MB`; }
