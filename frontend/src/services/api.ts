import axios, { AxiosError, type AxiosRequestConfig } from 'axios';

import type {
  ChatRequest,
  ChatResponse,
  ConversationSummary,
  DocInfo,
  ExportFormat,
  ID,
  Message,
  Source,
  SourceReference,
  ToolName,
  ToolResult,
  UploadResponse,
  UploadedDocument,
} from '../types';

const API_BASE_URL = import.meta.env.PROD
  ? ''
  : (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

export { API_BASE_URL };

const apiUrl = (path: string): string =>
  `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;

const TOKEN_KEY = 'auth_token';

const DEFAULT_TIMEOUT_MS = 20_000;
const AUTH_TIMEOUT_MS = 25_000;
const CHAT_TIMEOUT_MS = 120_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const TOOL_TIMEOUT_MS = 55_000;
const HEALTH_TIMEOUT_MS = 6_000;
const MAX_GET_RETRIES = 2;
const MAX_HEALTH_RETRIES = 4;

export class ServiceUnavailableError extends Error {
  constructor(message = 'Unable to connect right now. Please try again shortly.') {
    super(message);
    this.name = 'ServiceUnavailableError';
  }
}

export const getToken = (): string | null => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};

export const setToken = (token: string | null): void => {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // Storage may be unavailable in restricted browsing modes.
  }
};

/* ---------------- Auth expiration hook ---------------- */

type UnauthorizedHandler = (message: string) => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;
let unauthorizedNotified = false;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

export function resetUnauthorizedState(): void {
  unauthorizedNotified = false;
}

function notifyUnauthorized(): void {
  if (!getToken()) return;
  setToken(null);
  if (unauthorizedNotified) return;
  unauthorizedNotified = true;
  unauthorizedHandler?.('Your session has expired. Please sign in again.');
}

/* ---------------- HTTP Client ---------------- */

const http = axios.create({
  baseURL: API_BASE_URL,
  timeout: DEFAULT_TIMEOUT_MS,
});

http.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers.set('Authorization', `Bearer ${token}`);
  }
  return config;
});

function isAuthEndpoint(url?: string): boolean {
  return Boolean(
    url && (url.includes('/api/auth/login') || url.includes('/api/auth/signup'))
  );
}

function shouldRetryRequest(error: AxiosError, attempt: number): boolean {
  if (attempt >= MAX_GET_RETRIES) return false;
  if (axios.isCancel(error)) return false;

  const method = (error.config?.method ?? 'get').toLowerCase();
  if (method !== 'get') return false;

  if (!error.response) {
    return error.code !== 'ERR_CANCELED';
  }

  const status = error.response.status;
  return status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
}

function backoffDelay(attempt: number): number {
  const base = 350 * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 150);
  return Math.min(base + jitter, 2500);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Request cancelled', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Request cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function getWithRetry<T>(
  url: string,
  config?: AxiosRequestConfig
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await http.get<T>(url, config);
      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        if (error.response?.status === 401 && !isAuthEndpoint(url)) {
          notifyUnauthorized();
          throw error;
        }
        if (shouldRetryRequest(error, attempt)) {
          const delay = backoffDelay(attempt);
          console.warn(`Transient GET error for ${url}; retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_GET_RETRIES})`);
          await wait(delay, config?.signal as AbortSignal | undefined);
          continue;
        }
      }
      throw error;
    }
  }
}

http.interceptors.response.use(
  (response) => response,
  (error: AxiosError) => {
    if (error.response?.status === 401 && !isAuthEndpoint(error.config?.url)) {
      notifyUnauthorized();
    }
    return Promise.reject(error);
  }
);

/* ---------------- Health check ---------------- */

const HEALTH_CACHE_TTL_MS = 10_000;
let pendingHealthCheck: Promise<boolean> | null = null;
let pendingLiveCheck: Promise<boolean> | null = null;
let lastHealthyAt = 0;

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Request cancelled', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('Request cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

export async function checkLive(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    throw new DOMException('Request cancelled', 'AbortError');
  }
  if (!pendingLiveCheck) {
    pendingLiveCheck = (async () => {
      try {
        const response = await http.get<{ success?: boolean; status?: string }>('/api/health/live', {
          timeout: HEALTH_TIMEOUT_MS,
        });
        return response.status >= 200 && response.status < 300 && response.data?.success !== false;
      } catch {
        return false;
      }
    })().finally(() => {
      pendingLiveCheck = null;
    });
  }
  return raceWithSignal(pendingLiveCheck, signal);
}

export async function checkHealth(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    throw new DOMException('Request cancelled', 'AbortError');
  }
  if (Date.now() - lastHealthyAt < HEALTH_CACHE_TTL_MS) {
    return true;
  }
  if (!pendingHealthCheck) {
    pendingHealthCheck = (async () => {
      try {
        const response = await http.get<{ success?: boolean; status?: string }>('/api/health', {
          timeout: HEALTH_TIMEOUT_MS,
        });
        const healthy =
          response.status >= 200 &&
          response.status < 300 &&
          response.data?.success !== false;
        lastHealthyAt = healthy ? Date.now() : 0;
        return healthy;
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }
        lastHealthyAt = 0;
        console.warn('Service availability check failed:', error);
        return false;
      }
    })().finally(() => {
      pendingHealthCheck = null;
    });
  }
  return raceWithSignal(pendingHealthCheck, signal);
}

export async function waitForServiceReady(options: {
  signal?: AbortSignal;
  maxAttempts?: number;
  onWaiting?: () => void;
} = {}): Promise<boolean> {
  const { signal, maxAttempts = MAX_HEALTH_RETRIES, onWaiting } = options;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (signal?.aborted) {
      throw new DOMException('Request cancelled', 'AbortError');
    }

    const ready = await checkHealth(signal);
    if (ready) return true;

    if (attempt === 0) {
      onWaiting?.();
    }

    if (attempt + 1 < maxAttempts) {
      const delay = backoffDelay(attempt);
      console.warn(
        `Service not ready yet; retrying availability check in ${delay}ms (attempt ${attempt + 1}/${maxAttempts - 1})`
      );
      await wait(delay, signal);
    }
  }

  return false;
}

function isTransientAuthError(error: unknown): boolean {
  if (!axios.isAxiosError(error) || axios.isCancel(error)) return false;
  if (!error.response) {
    return error.code !== 'ERR_CANCELED';
  }
  const status = error.response.status;
  return status === 408 || status === 502 || status === 503 || status === 504;
}

/* ---------------- Auth ---------------- */

export interface AuthRequestOptions {
  signal?: AbortSignal;
  onWaiting?: () => void;
}

export async function signup(
  name: string,
  email: string,
  password: string,
  options: AuthRequestOptions = {}
) {
  const ready = await waitForServiceReady({
    signal: options.signal,
    onWaiting: options.onWaiting,
  });
  if (!ready) {
    throw new ServiceUnavailableError();
  }

  try {
    const { data } = await http.post<{ token: string; user: import('../types').User }>(
      '/api/auth/signup',
      { name, email, password },
      { timeout: AUTH_TIMEOUT_MS, signal: options.signal }
    );
    resetUnauthorizedState();
    setToken(data.token);
    return data.user;
  } catch (error) {
    if (isTransientAuthError(error)) {
      throw new ServiceUnavailableError();
    }
    throw error;
  }
}

export async function login(
  email: string,
  password: string,
  options: AuthRequestOptions = {}
) {
  const ready = await waitForServiceReady({
    signal: options.signal,
    onWaiting: options.onWaiting,
  });
  if (!ready) {
    throw new ServiceUnavailableError();
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { data } = await http.post<{ token: string; user: import('../types').User }>(
        '/api/auth/login',
        { email, password },
        { timeout: AUTH_TIMEOUT_MS, signal: options.signal }
      );
      resetUnauthorizedState();
      setToken(data.token);
      return data.user;
    } catch (error) {
      if (isAbortError(error)) throw error;

      // Never retry invalid credentials, validation errors, or rate limits.
      if (!isTransientAuthError(error)) {
        throw error;
      }

      if (attempt === 0) {
        options.onWaiting?.();
        const recovered = await waitForServiceReady({
          signal: options.signal,
          maxAttempts: 2,
          onWaiting: options.onWaiting,
        });
        if (!recovered) {
          throw new ServiceUnavailableError();
        }
        continue;
      }

      throw new ServiceUnavailableError();
    }
  }

  throw new ServiceUnavailableError();
}

export async function fetchCurrentUser() {
  const data = await getWithRetry<{ user: import('../types').User }>('/api/auth/me');
  return data.user;
}

export async function updateProfile(name: string): Promise<import('../types').User> {
  const { data } = await http.patch<{ user: import('../types').User }>('/api/auth/me', {
    name,
  });
  return data.user;
}

export async function logout() {
  const token = getToken();
  setToken(null);
  if (!token) return;
  try {
    await http.post(
      '/api/auth/logout',
      undefined,
      { headers: { Authorization: `Bearer ${token}` } }
    );
  } catch {
    // Best-effort server session cleanup; local sign-out is immediate.
  }
}

/* ---------------- Errors ---------------- */

export class StreamUnavailableError extends Error {
  constructor(message = 'Streaming endpoint is unavailable') {
    super(message);
    this.name = 'StreamUnavailableError';
  }
}

export const isAbortError = (error: unknown): boolean => {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    axios.isCancel(error)
  );
};

const SAFE_TECHNICAL_PATTERN =
  /(render|vercel|serverless|cold\s*start|backend|traceback|exception|stack\s*trace|turso|libsql|sqlite|psycopg|boto3|r2_|gemini|openai|http\s+\d{3}|localhost|127\.0\.0\.1|:\d{4}|econnrefused|network\s*error|failed\s*to\s*fetch)/i;

function sanitizeMessage(candidate: unknown, fallback: string): string {
  if (typeof candidate !== 'string') return fallback;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.length > 180) return fallback;
  if (SAFE_TECHNICAL_PATTERN.test(trimmed)) return fallback;
  return trimmed;
}

export function getErrorMessage(error: unknown): string {
  if (isAbortError(error)) {
    return '';
  }

  if (error instanceof ServiceUnavailableError) {
    return error.message;
  }

  if (axios.isAxiosError(error)) {
    const axiosError = error as AxiosError<{
      detail?: string;
      message?: string;
      error?: string;
    }>;

    if (axiosError.code === 'ECONNABORTED') {
      if (isAuthEndpoint(axiosError.config?.url)) {
        return 'Unable to connect right now. Please try again shortly.';
      }
      return 'This is taking longer than expected. Please try again.';
    }

    if (axiosError.response) {
      const status = axiosError.response.status;
      const data = axiosError.response.data;
      const serverMessage = data?.detail || data?.message || data?.error;

      if (status === 401) {
        if (axiosError.config?.url?.includes('/api/auth/login')) {
          return 'Invalid email or password.';
        }
        return sanitizeMessage(serverMessage, 'Your session has expired. Please sign in again.');
      }
      if (status === 403) {
        return 'You do not have permission to perform this action.';
      }
      if (status === 404) {
        return sanitizeMessage(serverMessage, 'The requested item could not be found.');
      }
      if (status === 409) {
        return sanitizeMessage(serverMessage, 'This action could not be completed because it conflicts with existing data.');
      }
      if (status === 413) {
        return 'This file is too large to upload. Please choose a smaller file.';
      }
      if (status === 422) {
        return sanitizeMessage(serverMessage, 'Please check your input and try again.');
      }
      if (status === 429) {
        return 'Too many requests right now. Please wait a moment and try again.';
      }
      if (status >= 500) {
        console.error('Server error response:', status, serverMessage);
        if (isAuthEndpoint(axiosError.config?.url)) {
          return 'Unable to connect right now. Please try again shortly.';
        }
        return 'Something went wrong. Please try again.';
      }

      return sanitizeMessage(serverMessage, 'Unable to complete your request. Please try again.');
    }

    console.error('Network error:', axiosError.message);
    return 'Unable to connect right now. Please try again shortly.';
  }

  if (error instanceof TypeError) {
    console.error('Request error:', error.message);
    return 'Unable to complete your request. Please check your connection and try again.';
  }

  if (error instanceof Error) {
    return sanitizeMessage(error.message, 'Something went wrong. Please try again.');
  }

  return 'Something went wrong. Please try again.';
}

/* ---------------- Source normalization ---------------- */

export function normalizeSources(
  sources: Array<Source | SourceReference> = []
): Source[] {
  const normalized = sources.map((source, index) => {
    if ('filename' in source) {
      return {
        n: index + 1,
        document_id: source.document_id,
        document: source.filename,
        page: source.page_number ?? null,
        snippet: source.excerpt ?? '',
        chunk_id: source.chunk_id ?? null,
        relevance_score: source.relevance_score ?? null,
      };
    }

    return {
      ...source,
      n: source.n ?? index + 1,
    };
  });
  const seen = new Set<string>();
  return normalized
    .filter((source) => {
      const key = `${source.document_id || source.document}:${source.page ?? 'unknown'}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((source, index) => ({ ...source, n: index + 1 }));
}

/* ---------------- Documents ---------------- */

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const DIRECT_R2_THRESHOLD_BYTES = 4 * 1024 * 1024;

export async function uploadDocument(
  file: File,
  chatId: ID | null
): Promise<UploadResponse> {
  if (file.size > MAX_UPLOAD_BYTES) {
    return {
      success: false,
      message: 'File exceeds the 10 MB limit.',
      documents: [],
      errors: [{ filename: file.name, error: 'File exceeds the maximum size of 10 MB.' }],
      total_uploaded: 0,
      total_failed: 1,
    };
  }

  // Use direct-to-R2 presigned upload for files > 4 MB to bypass Vercel's 4.5 MB body limit.
  if (file.size > DIRECT_R2_THRESHOLD_BYTES) {
    try {
      const { data: presign } = await http.post<{
        success: boolean;
        direct_upload: boolean;
        document_id?: string;
        object_key?: string;
        upload_url?: string;
        content_type?: string;
      }>('/api/documents/presign', {
        filename: file.name,
        file_size: file.size,
        content_type: file.type || undefined,
      });

      if (presign.direct_upload && presign.upload_url && presign.document_id && presign.object_key) {
        const putRes = await fetch(presign.upload_url, {
          method: 'PUT',
          headers: {
            'Content-Type': presign.content_type || 'application/octet-stream',
          },
          body: file,
        });
        if (!putRes.ok) {
          throw new Error('Unable to upload file to storage.');
        }

        const { data: completed } = await http.post<UploadResponse>(
          '/api/documents/complete-upload',
          {
            document_id: presign.document_id,
            object_key: presign.object_key,
            filename: file.name,
            file_size: file.size,
            conversation_id: chatId ? String(chatId) : null,
          },
          { timeout: UPLOAD_TIMEOUT_MS }
        );
        return completed;
      }
    } catch (error) {
      return {
        success: false,
        message: 'Document upload failed.',
        documents: [],
        errors: [{ filename: file.name, error: getErrorMessage(error) }],
        total_uploaded: 0,
        total_failed: 1,
      };
    }
  }

  const form = new FormData();
  form.append('files', file);

  if (chatId !== null) {
    form.append('conversation_id', String(chatId));
  }

  const { data } = await http.post<UploadResponse>(
    '/api/documents/upload',
    form,
    { timeout: UPLOAD_TIMEOUT_MS }
  );

  return data;
}

export async function deleteDocument(id: ID): Promise<void> {
  await http.delete(`/api/documents/${id}`);
}

export async function fetchDocuments(chatId: ID): Promise<DocInfo[]> {
  const data = await getWithRetry<{
    documents: UploadedDocument[];
    total: number;
  }>(`/api/conversations/${chatId}/documents`);

  return (data.documents ?? []).map((document) => ({
    id: document.id,
    filename: document.filename,
    pages: document.total_pages ?? 0,
  }));
}

export async function fetchAllDocuments(): Promise<UploadedDocument[]> {
  const data = await getWithRetry<{ documents: UploadedDocument[]; total: number }>(
    '/api/documents/'
  );
  return data.documents ?? [];
}

/* ---------------- Chat ---------------- */

export async function chatOnce(
  payload: ChatRequest,
  signal?: AbortSignal
): Promise<ChatResponse> {
  const { data } = await http.post<ChatResponse>(
    '/api/chat/',
    {
      ...payload,
      stream: false,
    },
    {
      timeout: CHAT_TIMEOUT_MS,
      signal,
    }
  );

  return data;
}

/* ---------------- Streaming chat ---------------- */

interface StreamHandlers {
  signal: AbortSignal;
  onToken: (text: string) => void;
  onConversationId: (id: ID) => void;
  onSources?: (sources: SourceReference[]) => void;
}

interface StreamEvent {
  type: 'token' | 'sources' | 'done' | 'error' | string;
  content?: string;
  sources?: SourceReference[];
  conversation_id?: string;
  message?: string;
}

export async function streamChat(
  payload: ChatRequest,
  handlers: StreamHandlers
): Promise<void> {
  const token = getToken();
  const response = await fetch(apiUrl('/api/chat/'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      ...payload,
      stream: true,
    }),
    signal: handlers.signal,
  });

  if (response.status === 401) {
    notifyUnauthorized();
    throw new Error('Your session has expired. Please sign in again.');
  }

  if (response.status === 404 || response.status === 405) {
    let detail = '';
    try {
      const data = await response.clone().json();
      detail = typeof data?.detail === 'string' ? data.detail : '';
    } catch {
      // Missing-route response may not be JSON.
    }

    const genericRouteError =
      (response.status === 404 && detail.toLowerCase() === 'not found') ||
      (response.status === 405 && detail.toLowerCase() === 'method not allowed');
    if (detail && !genericRouteError) {
      throw new Error(sanitizeMessage(detail, 'The requested item could not be found.'));
    }
    throw new StreamUnavailableError();
  }

  if (!response.ok || !response.body) {
    let message = 'Unable to complete your request. Please try again.';
    try {
      const data = await response.json();
      message = sanitizeMessage(data?.detail || data?.message, message);
    } catch {
      // Keep the default safe message.
    }
    console.error('Streaming chat failed with status:', response.status);
    throw new Error(message);
  }

  const headerConversationId = response.headers.get('X-Conversation-Id');
  if (headerConversationId) {
    handlers.onConversationId(headerConversationId);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processEvent = (rawEvent: string): void => {
    const lines = rawEvent.split(/\r?\n/);
    const dataLines = lines
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());

    if (dataLines.length === 0) return;

    const data = dataLines.join('\n');
    if (!data || data === '[DONE]') return;

    let event: StreamEvent;
    try {
      event = JSON.parse(data) as StreamEvent;
    } catch {
      return;
    }

    switch (event.type) {
      case 'token':
        if (event.content) {
          handlers.onToken(event.content);
        }
        break;

      case 'sources':
        handlers.onSources?.(event.sources ?? []);
        break;

      case 'done':
        if (event.conversation_id) {
          handlers.onConversationId(event.conversation_id);
        }
        break;

      case 'error':
        console.error('Streaming event error:', event.message);
        throw new Error(
          sanitizeMessage(event.message, 'Unable to complete your request. Please try again.')
        );
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.search(/\r?\n\r?\n/);

    while (boundary !== -1) {
      const eventText = buffer.slice(0, boundary);
      const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0];
      buffer = buffer.slice(boundary + (separator?.length ?? 2));
      processEvent(eventText);
      boundary = buffer.search(/\r?\n\r?\n/);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    processEvent(buffer);
  }
}

/* ---------------- Conversations / History ---------------- */

export async function fetchConversations(): Promise<ConversationSummary[]> {
  const data = await getWithRetry<{
    conversations: ConversationSummary[];
    total: number;
  }>('/api/conversations/');

  return data.conversations ?? [];
}

export async function fetchConversationMessages(id: ID): Promise<Message[]> {
  const data = await getWithRetry<{
    messages: Array<{
      id: string;
      conversation_id: string;
      role: 'user' | 'assistant' | 'system';
      content: string;
      sources?: SourceReference[];
      created_at?: string | null;
    }>;
    total: number;
  }>(`/api/conversations/${id}/messages`);

  return (data.messages ?? []).map((message, index) => ({
    id: message.id || `${id}-${index}`,
    role: message.role,
    content: message.content,
    timestamp: message.created_at
      ? new Date(message.created_at).getTime()
      : Date.now(),
    sources: normalizeSources(message.sources ?? []),
  }));
}

export async function renameConversation(id: ID, title: string): Promise<void> {
  await http.patch(`/api/conversations/${id}`, { title });
}

export async function deleteConversation(id: ID): Promise<void> {
  await http.delete(`/api/conversations/${id}`);
}

export async function clearConversation(id: ID): Promise<void> {
  await http.delete(`/api/conversations/${id}/messages`);
}

/* ---------------- AI Tools ---------------- */

export async function runTool(
  documentIds: ID[],
  tool: ToolName
): Promise<ToolResult> {
  const body =
    tool === 'extract'
      ? {
          document_ids: documentIds,
          query: 'Extract the key names, dates, amounts, deadlines, and important details.',
        }
      : { document_ids: documentIds };
  const { data } = await http.post<ToolResult>(`/api/tools/${tool}`, body, {
    timeout: TOOL_TIMEOUT_MS,
  });

  return data;
}

function parseSuggestionText(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:\d+[.)]\s*|[-*•]\s*)/, '').trim())
    .filter((line) => line.length >= 5)
    .slice(0, 8);
}

export async function fetchSuggestions(
  chatId: ID,
  selectedDocumentIds?: ID[]
): Promise<string[]> {
  try {
    let documentIds = selectedDocumentIds;
    if (!documentIds) {
      const docsData = await getWithRetry<{ documents: UploadedDocument[] }>(
        `/api/conversations/${chatId}/documents`
      );
      documentIds = (docsData.documents ?? []).map((document) => document.id);
    }
    if (!documentIds.length) return [];

    const { data } = await http.post<{ questions?: string[]; suggestions?: string }>(
      '/api/tools/suggestions',
      {
        conversation_id: chatId,
        document_ids: documentIds,
      },
      { timeout: TOOL_TIMEOUT_MS }
    );

    if (Array.isArray(data.questions) && data.questions.length > 0) {
      return data.questions;
    }
    return parseSuggestionText(data.suggestions);
  } catch {
    return [];
  }
}

/* ---------------- Export ---------------- */

export async function downloadExport(
  format: ExportFormat,
  conversationId: ID
): Promise<void> {
  const { data, headers } = await http.post<Blob>(
    `/api/export/${format}`,
    {
      conversation_id: conversationId,
      format,
      include_sources: true,
    },
    { responseType: 'blob', timeout: TOOL_TIMEOUT_MS }
  );
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  const disposition = String(headers['content-disposition'] ?? '');
  const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const regularName = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  let filename = encodedName ? decodeURIComponent(encodedName) : regularName;
  if (!filename) filename = `conversation.${format}`;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
