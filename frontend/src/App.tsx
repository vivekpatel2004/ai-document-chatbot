import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import ChatPage from './components/ChatPage';
import ConfirmDialog from './components/ConfirmDialog';
import type { Confirmation } from './components/ConfirmDialog';
import { FileIcon, MenuIcon } from './components/Icons';
import WorkspaceSidebar from './components/WorkspaceSidebar';
import { useChat } from './hooks/useChat';
import AuthPage from './pages/AuthPage';
import DashboardPage from './pages/DashboardPage';
import DocumentsPage from './pages/DocumentsPage';
import HistoryPage from './pages/HistoryPage';
import ProfilePage from './pages/ProfilePage';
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
  updateProfile,
} from './services/api';
import type { ExportFormat, UploadedDocument, User } from './types';

type Page = 'dashboard' | 'chat' | 'documents' | 'history' | 'settings';

const PAGE_TITLES: Record<Page, string> = {
  dashboard: 'Overview',
  chat: 'New chat',
  documents: 'Documents',
  history: 'Chat history',
  settings: 'Profile & Settings',
};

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
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    localStorage.getItem('docchat-theme') === 'light' ? 'light' : 'dark'
  );
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [docsBusy, setDocsBusy] = useState(true);
  const [documentsError, setDocumentsError] = useState('');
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

  const title =
    chat.history.find((item) => item.id === chat.conversationId)?.title ??
    (chat.docs[0]?.filename ? `Chat about ${chat.docs[0].filename}` : 'New chat');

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
    if (!getToken()) {
      setAuthChecked(true);
      return;
    }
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
      if (requestToken === documentsRequestToken.current && ownerToken === workspaceToken.current) {
        setDocuments(result);
      }
    } catch (error) {
      if (requestToken === documentsRequestToken.current && ownerToken === workspaceToken.current) {
        setDocumentsError(getErrorMessage(error));
      }
    } finally {
      if (requestToken === documentsRequestToken.current && ownerToken === workspaceToken.current) {
        setDocsBusy(false);
      }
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
      const signedIn =
        authMode === 'signup'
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
        message:
          result.uploaded === 1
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
    try {
      await deleteDocument(document.id);
      chat.forgetDoc(document.id);
      await loadDocuments();
      setNotice({ kind: 'success', message: 'Document deleted.' });
    } catch (error) {
      setNotice({ kind: 'error', message: getErrorMessage(error) });
    }
  };

  const handleSaveProfileName = async (name: string) => {
    setNotice(null);
    try {
      const updated = await updateProfile(name);
      setUser(updated);
      setNotice({ kind: 'success', message: 'Profile updated successfully.' });
    } catch (error) {
      setNotice({ kind: 'error', message: getErrorMessage(error) });
    }
  };

  if (!authChecked) {
    return (
      <div className="boot-screen">
        <div className="brand-mark"><FileIcon /></div>
        <span>Preparing your workspace…</span>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPage
        mode={authMode}
        setMode={(mode) => {
          if (authBusy) return;
          setAuthMode(mode);
          setAuthError('');
        }}
        name={authName}
        setName={setAuthName}
        email={authEmail}
        setEmail={setAuthEmail}
        password={authPassword}
        setPassword={setAuthPassword}
        error={authError}
        status={authStatus}
        busy={authBusy}
        onSubmit={handleAuth}
      />
    );
  }

  const nav = (next: Page) => {
    setPage(next);
    setDrawer(false);
  };

  const openDocumentChat = (doc: UploadedDocument) => {
    chat.startDocumentChat({ id: doc.id, filename: doc.filename, pages: doc.total_pages });
    nav('chat');
  };

  const openHistoryConversation = (id: string) => {
    void chat.openConversation(id);
    nav('chat');
  };

  return (
    <div className="app-shell">
      <WorkspaceSidebar
        page={page}
        user={user}
        open={drawer}
        history={chat.history}
        historyError={chat.historyError}
        historyLoading={chat.historyLoading}
        conversationId={chat.conversationId}
        onNavigate={nav}
        onNewChat={() => {
          chat.newChat();
          nav('chat');
        }}
        onOpenConversation={openHistoryConversation}
        onSignOut={signOut}
      />

      <main className="app-main">
        <header className="app-topbar">
          <button className="mobile-menu" onClick={() => setDrawer(true)} aria-label="Open navigation">
            <MenuIcon />
          </button>
          <div className="breadcrumb">
            <span>AI Document Chatbot</span>
            <b>/</b>
            <strong>{page === 'chat' ? title : PAGE_TITLES[page]}</strong>
          </div>
          <div className="topbar-tools">
            <button
              className="theme-toggle"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title="Toggle theme"
            >
              <span>{theme === 'dark' ? '☼' : '☾'}</span>
            </button>
            <button className="top-avatar" onClick={() => nav('settings')} aria-label="Profile and settings">
              {user.name.slice(0, 1).toUpperCase()}
            </button>
          </div>
        </header>

        <input
          ref={pickerRef}
          type="file"
          hidden
          multiple
          accept=".pdf,.docx,.txt"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length) void handleUpload(files);
            event.target.value = '';
          }}
        />

        {notice && (
          <div className={`toast ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'} aria-live="polite">
            {notice.message}
            <button onClick={() => setNotice(null)} aria-label="Dismiss notification">×</button>
          </div>
        )}

        {page === 'dashboard' && (
          <DashboardPage
            user={user}
            documents={documents}
            docsBusy={docsBusy}
            documentsError={documentsError}
            history={chat.history}
            historyLoading={chat.historyLoading}
            historyError={chat.historyError}
            uploading={chat.uploading}
            onUploadClick={() => pickerRef.current?.click()}
            onNewChat={() => {
              chat.newChat();
              nav('chat');
            }}
            onOpenDocument={openDocumentChat}
            onOpenConversation={openHistoryConversation}
            onViewAllDocuments={() => nav('documents')}
            onViewAllHistory={() => nav('history')}
            formatDate={formatDate}
          />
        )}

        {page === 'documents' && (
          <DocumentsPage
            documents={documents}
            docsBusy={docsBusy}
            documentsError={documentsError}
            uploading={chat.uploading}
            onUploadClick={() => pickerRef.current?.click()}
            onDropFiles={(files) => void handleUpload(files)}
            onOpenDocument={openDocumentChat}
            onRequestDelete={(doc) =>
              setConfirmation({
                title: 'Delete document?',
                description: `“${doc.filename}” and its searchable content will be deleted.`,
                actionLabel: 'Delete document',
                onConfirm: () => removeDocument(doc),
              })
            }
            formatDate={formatDate}
            formatSize={formatSize}
          />
        )}

        {page === 'history' && (
          <HistoryPage
            history={chat.history}
            historyLoading={chat.historyLoading}
            historyError={chat.historyError}
            onNewChat={() => {
              chat.newChat();
              nav('chat');
            }}
            onOpenConversation={openHistoryConversation}
            onRequestDelete={(item) =>
              setConfirmation({
                title: 'Delete conversation?',
                description: `“${item.title}” and its messages will be deleted. Uploaded documents stay in your library.`,
                actionLabel: 'Delete conversation',
                onConfirm: async () => {
                  await chat.deleteChat(item.id);
                  await loadDocuments();
                },
              })
            }
            formatDate={formatDate}
          />
        )}

        {page === 'settings' && (
          <ProfilePage
            user={user}
            documentCount={documents.length}
            conversationCount={chat.history.length}
            theme={theme}
            onThemeChange={setTheme}
            onSaveName={handleSaveProfileName}
            onSignOut={signOut}
          />
        )}

        {page === 'chat' && (
          <ChatPage
            chat={chat}
            title={title}
            documents={documents}
            exportBusy={exportBusy}
            onUploadClick={() => pickerRef.current?.click()}
            onExport={(format) => void exportChat(format)}
          />
        )}
      </main>

      <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />
    </div>
  );
}

function formatDate(value?: string | null) {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }).format(date);
}

function formatSize(bytes: number) {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
