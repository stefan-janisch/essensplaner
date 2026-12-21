export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

let onUnauthorized: (() => void) | null = null;

export function setOnUnauthorized(handler: () => void) {
  onUnauthorized = handler;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (res.status === 401) {
    onUnauthorized?.();
    throw new ApiError(401, 'Nicht authentifiziert');
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: 'Unbekannter Fehler' }));
    throw new ApiError(res.status, body.error || 'Unbekannter Fehler');
  }

  return res.json();
}

/**
 * POST whose answer is NDJSON (one JSON object per line, e.g. /api/recipe-chat): calls `onEvent`
 * for every line as it arrives. Errors before the stream starts come as the usual JSON error.
 */
async function stream<E>(path: string, body: unknown, onEvent: (event: E) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (res.status === 401) {
    onUnauthorized?.();
    throw new ApiError(401, 'Nicht authentifiziert');
  }
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({ error: 'Unbekannter Fehler' }));
    throw new ApiError(res.status, err.error || 'Unbekannter Fehler');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const emit = (line: string) => {
    const text = line.trim();
    if (text) onEvent(JSON.parse(text) as E);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      emit(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  }
  emit(buffer + decoder.decode());
}

export const api = {
  stream,
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined }),
  /** `keepalive`: the request survives closing the page (see utils/deferredDelete). */
  delete: <T>(path: string, options: { keepalive?: boolean } = {}) => request<T>(path, { method: 'DELETE', ...options }),
  upload: async <T>(path: string, formData: FormData, method: 'POST' | 'PUT' = 'POST'): Promise<T> => {
    const res = await fetch(`${API_URL}${path}`, {
      method,
      credentials: 'include',
      body: formData,
      // No Content-Type header — let browser set multipart boundary
    });
    if (res.status === 401) {
      onUnauthorized?.();
      throw new ApiError(401, 'Nicht authentifiziert');
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: 'Unbekannter Fehler' }));
      throw new ApiError(res.status, body.error || 'Unbekannter Fehler');
    }
    return res.json();
  },
  /** POST whose answer is a file (e.g. /api/image-search/fetch): the blob plus the response headers. */
  postBlob: async (path: string, body: unknown): Promise<{ blob: Blob; headers: Headers }> => {
    const res = await fetch(`${API_URL}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 401) {
      onUnauthorized?.();
      throw new ApiError(401, 'Nicht authentifiziert');
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Unbekannter Fehler' }));
      throw new ApiError(res.status, err.error || 'Unbekannter Fehler');
    }
    return { blob: await res.blob(), headers: res.headers };
  },
  url: API_URL,
};
