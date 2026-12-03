import http from 'node:http';
import { Readable } from 'node:stream';
// Minimal Server-Sent-Events reader for fetch() responses.
export async function* readSSE(res, signal) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        let event = 'message', data = '';
        for (const line of chunk.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).replace(/^ /, '');
        }
        if (data) yield { event, data };
      }
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

export class ApiError extends Error {
  constructor(status, body) {
    super(`API error ${status}: ${String(body).slice(0, 600)}`);
    this.status = status;
    this.retryable = status === 429 || status === 408 || status === 409 || status >= 500 || status === 529;
  }
}

// Local servers (Ollama / LM Studio) can take many minutes before the first byte on a CPU,
// and fetch() gives up after 5 minutes — so talk to them with node:http and no timeout.
const isLocal = u => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/)/.test(u);
function localFetch(url, opts) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: opts.method || 'GET', headers: opts.headers, timeout: 0 }, res => {
      resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode,
        headers: { get: k => { const v = res.headers[k.toLowerCase()]; return Array.isArray(v) ? v.join(', ') : v ?? null; } },
        body: Readable.toWeb(res),
        text: async () => { let t = ''; for await (const c of res) t += c; return t; },
      });
    });
    req.on('error', reject);
    opts.signal?.addEventListener('abort', () => { req.destroy(); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

// fetch with retries for rate limits / overload / network hiccups
export async function fetchRetry(url, opts, { tries = 5, onRetry } = {}) {
  let last;
  for (let a = 0; a < tries; a++) {
    try {
      const res = isLocal(url) ? await localFetch(url, opts) : await fetch(url, opts);
      if (res.ok) return res;
      const body = await res.text().catch(() => '');
      last = new ApiError(res.status, body);
      if (!last.retryable) throw last;
      const ra = parseFloat(res.headers.get('retry-after') || '');
      const wait = Number.isFinite(ra) ? ra * 1000 : Math.min(30000, 1500 * 2 ** a);
      onRetry?.(last, wait);
      await sleep(wait, opts.signal);
    } catch (e) {
      if (e.name === 'AbortError' || (e instanceof ApiError && !e.retryable)) throw e;
      last = e;
      if (a === tries - 1) break;
      const wait = Math.min(30000, 1500 * 2 ** a);
      onRetry?.(e, wait);
      await sleep(wait, opts.signal);
    }
  }
  throw last;
}

export function sleep(ms, signal) {
  return new Promise((ok, no) => {
    const t = setTimeout(ok, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); no(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
}
