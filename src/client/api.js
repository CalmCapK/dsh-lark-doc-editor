export const API_BASE = '/dsh-lark-doc-editor/api';

export class ApiError extends Error {
  constructor(code, message, extra = {}) {
    super(message || '请求失败');
    this.name = 'ApiError';
    this.code = code || 'ERROR';
    Object.assign(this, extra);
  }
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('NETWORK', `无法连接插件服务：${error?.message || error}`);
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok || !data || data.ok === false) {
    const err = data?.error || {};
    throw new ApiError(err.code || `HTTP_${res.status}`, err.message || `请求失败（HTTP ${res.status}）`, err);
  }
  return data.data;
}

/** Subscribe to host SSE events; auto-reconnects until the returned disposer is called. */
export function openEvents(onEvent) {
  let es = null;
  let closed = false;
  let retryTimer = null;
  const schedule = () => {
    if (closed || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, 3000);
  };
  const connect = () => {
    if (closed) return;
    try {
      es = new EventSource(`${API_BASE}/events`);
    } catch {
      schedule();
      return;
    }
    es.addEventListener('message', (event) => {
      try { onEvent(JSON.parse(event.data)); } catch { /* ignore malformed */ }
    });
    es.onerror = () => {
      try { es?.close(); } catch { /* ignore */ }
      es = null;
      schedule();
    };
  };
  connect();
  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    try { es?.close(); } catch { /* ignore */ }
  };
}
