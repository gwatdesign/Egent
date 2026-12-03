// Web tools: search, read a page, download a file.
import fs from 'node:fs';
import path from 'node:path';
import { resolvePath, fmtSize } from './files.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

export function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript|svg|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<a\s[^>]*href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi, (m, h, t) => { const tt = t.replace(/<[^>]+>/g, '').trim(); return tt ? `${tt} (${h})` : ''; })
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
}

async function get(url, signal, ms = 30000) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  signal?.addEventListener('abort', () => ac.abort(), { once: true });
  try { return await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'en,fa;q=0.8' }, signal: ac.signal, redirect: 'follow' }); }
  finally { clearTimeout(t); }
}

export const webTools = [
  {
    name: 'web_search',
    risk: 'read',
    description: 'Search the web. Returns titles, links and snippets. Then use web_fetch to read a page.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, max: { type: 'integer' } }, required: ['query'] },
    async run({ query, max = 8 }, ctx) {
      if (ctx.cfg.tavilyKey) {
        const r = await fetch('https://api.tavily.com/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ api_key: ctx.cfg.tavilyKey, query, max_results: max }), signal: ctx.signal });
        const j = await r.json();
        return (j.results || []).map((x, i) => `${i + 1}. ${x.title}\n${x.url}\n${(x.content || '').slice(0, 400)}`).join('\n\n') || 'No results';
      }
      const r = await get('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), ctx.signal);
      const h = await r.text(); const out = [];
      const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
      let m;
      while ((m = re.exec(h)) && out.length < max) {
        let u = m[1]; const q = u.match(/uddg=([^&]+)/); if (q) u = decodeURIComponent(q[1]);
        out.push(`${out.length + 1}. ${htmlToText(m[2])}\n${u}\n${htmlToText(m[3] || '').slice(0, 300)}`);
      }
      return out.join('\n\n') || 'No results (search may be blocked on this network — try a VPN/proxy or set TAVILY_API_KEY).';
    },
  },
  {
    name: 'web_fetch',
    risk: 'read',
    description: 'Open a web page (or JSON/text URL) and return its readable text with links. Long pages are cut; use offset to read further.',
    input_schema: { type: 'object', properties: { url: { type: 'string' }, offset: { type: 'integer' }, max_chars: { type: 'integer' } }, required: ['url'] },
    async run({ url, offset = 0, max_chars = 40000 }, ctx) {
      const r = await get(url, ctx.signal);
      const ct = r.headers.get('content-type') || '';
      const raw = await r.text();
      let text = /html/.test(ct) ? htmlToText(raw) : raw;
      const title = (raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
      const total = text.length; text = text.slice(offset, offset + max_chars);
      return `HTTP ${r.status} ${r.url}\n${title ? 'Title: ' + htmlToText(title) + '\n' : ''}Length: ${total} chars${offset + max_chars < total ? ` (showing ${offset}-${offset + max_chars}; read on with offset=${offset + max_chars})` : ''}\n\n${text}`;
    },
  },
  {
    name: 'download_file',
    risk: 'edit',
    description: 'Download a URL (image, PDF, video, zip…) into a file in the workspace.',
    input_schema: { type: 'object', properties: { url: { type: 'string' }, path: { type: 'string', description: 'where to save, e.g. downloads/car1.jpg' } }, required: ['url', 'path'] },
    async run({ url, path: p }, ctx) {
      const abs = resolvePath(ctx, p);
      const r = await get(url, ctx.signal, 300000);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, buf);
      return `Saved ${abs} (${fmtSize(buf.length)}, ${r.headers.get('content-type') || '?'})`;
    },
  },
];
