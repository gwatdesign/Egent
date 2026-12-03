// Web panel: chat UI + JSON/SSE API on http://127.0.0.1:3737
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './config.js';
import { Agent, listSessions, newId } from './agent.js';
import { makeProvider } from './providers/index.js';

const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

export function startServer(cfg, { port = cfg.port, host = cfg.host, quiet = false } = {}) {
  process.on('uncaughtException', e => console.error('[egent] unexpected error (kept running):', e?.message || e));
  process.on('unhandledRejection', e => console.error('[egent] unhandled:', e?.message || e));
  const provider = makeProvider(cfg);
  const S = new Map(); // id → { agent, running, abort, waits: Map(id→resolve), clients:Set, buf:[] }
  const token = cfg.uiPassword ? crypto.createHash('sha256').update('egent:' + cfg.uiPassword).digest('hex') : '';

  const state = id => {
    if (S.has(id)) return S.get(id);
    let agent;
    const st = { running: false, abort: null, waits: new Map(), clients: new Set(), buf: [] };
    const emit = e => { st.buf.push(e); if (st.buf.length > 4000) st.buf.splice(0, 1000); const line = `data: ${JSON.stringify(e)}\n\n`; for (const c of st.clients) c.write(line); };
    const approve = req => new Promise(res => st.waits.set(req.id, res));
    try { agent = Agent.load(cfg, id, { provider, emit, approve }); } catch { agent = new Agent(cfg, { provider, emit, approve, session: { id, title: '', created: Date.now(), messages: [] } }); }
    st.agent = agent; st.emit = emit; S.set(id, st); return st;
  };

  const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  const body = (req, max = 2e8) => new Promise((ok, no) => { const ch = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { no(new Error('too big')); req.destroy(); } else ch.push(d); }); req.on('end', () => ok(Buffer.concat(ch))); req.on('error', no); });
  const authed = req => !token || (req.headers.cookie || '').split(/;\s*/).includes('egk=' + token);

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://x'); const p = u.pathname;
      if (p === '/' || p === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(path.join(ROOT, 'ui', 'index.html'))); }
      if (p.startsWith('/fonts/') || p === '/logo.webp' || p === '/favicon.png') {
        const f = path.join(ROOT, 'ui', path.normalize(p).replace(/^([/\\])+/, ''));
        if (!f.startsWith(path.join(ROOT, 'ui')) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'cache-control': 'max-age=86400' }); return res.end(fs.readFileSync(f));
      }
      if (p === '/api/login' && req.method === 'POST') {
        const { p: pw } = JSON.parse((await body(req, 4096)).toString() || '{}');
        if (!token || crypto.createHash('sha256').update('egent:' + pw).digest('hex') !== token) { await new Promise(r => setTimeout(r, 800)); return json(res, 401, { error: 'bad' }); }
        res.setHeader('set-cookie', `egk=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`); return json(res, 200, { ok: 1 });
      }
      if (p.startsWith('/api/') && !authed(req)) return json(res, 401, { error: 'auth' });
      if (p.startsWith('/api/') && req.method === 'POST' && req.headers['x-egent'] !== '1') return json(res, 403, { error: 'csrf' });

      if (p === '/api/info') return json(res, 200, { model: cfg.model, provider: cfg.provider, mode: cfg.mode, site: cfg.siteUrl, siteReady: !!(cfg.siteUser && cfg.sitePass), repo: cfg.siteRepo || '', keyReady: !!cfg.apiKey || /localhost|127\.0\.0\.1/.test(cfg.baseUrl) || cfg.provider === 'mock', workspace: cfg.workspace });
      if (p === '/api/sessions') return json(res, 200, listSessions(cfg).map(s => ({ ...s, running: !!S.get(s.id)?.running })));
      if (p === '/api/new' && req.method === 'POST') return json(res, 200, { id: newId() });
      if (p === '/api/session') {
        const st = state(u.searchParams.get('s'));
        return json(res, 200, { id: st.agent.session.id, title: st.agent.session.title, messages: slim(st.agent.messages), todos: st.agent.todos, mode: st.agent.mode, running: st.running, usage: st.agent.usage });
      }
      if (p === '/api/delete' && req.method === 'POST') {
        const { s } = JSON.parse((await body(req, 4096)).toString()); const f = path.join(cfg.sessionsDir, path.basename(s) + '.json');
        if (S.get(s)?.running) return json(res, 409, { error: 'running' });
        S.delete(s); if (fs.existsSync(f)) fs.unlinkSync(f); return json(res, 200, { ok: 1 });
      }
      if (p === '/api/stream') {
        const st = state(u.searchParams.get('s'));
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(`data: ${JSON.stringify({ type: 'hello', running: st.running })}\n\n`);
        if (st.running) for (const e of st.buf) res.write(`data: ${JSON.stringify(e)}\n\n`);
        st.clients.add(res); const ka = setInterval(() => res.write(': ka\n\n'), 20000);
        req.on('close', () => { clearInterval(ka); st.clients.delete(res); });
        return;
      }
      if (p === '/api/upload' && req.method === 'POST') {
        const name = (u.searchParams.get('name') || 'file').replace(/[^\w.\-؀-ۿ ]+/g, '_').slice(-120);
        const dir = path.join(cfg.workspace, 'uploads'); fs.mkdirSync(dir, { recursive: true });
        const f = path.join(dir, `${Date.now().toString(36)}-${name}`); fs.writeFileSync(f, await body(req));
        return json(res, 200, { path: f, name });
      }
      if (p === '/api/mode' && req.method === 'POST') {
        const { s, mode } = JSON.parse((await body(req, 4096)).toString()); const st = state(s);
        if (['ask', 'auto-edit', 'auto'].includes(mode)) st.agent.mode = mode; return json(res, 200, { mode: st.agent.mode });
      }
      if (p === '/api/approve' && req.method === 'POST') {
        const { s, id, ans } = JSON.parse((await body(req, 4096)).toString()); const st = state(s); const w = st.waits.get(id);
        if (w) { st.waits.delete(id); w(ans); st.emit({ type: 'approval_done', id, ans }); } return json(res, 200, { ok: !!w });
      }
      if (p === '/api/stop' && req.method === 'POST') {
        const { s } = JSON.parse((await body(req, 4096)).toString()); const st = state(s);
        st.abort?.abort(); for (const [k, w] of st.waits) { w('no'); st.waits.delete(k); } return json(res, 200, { ok: 1 });
      }
      if (p === '/api/chat' && req.method === 'POST') {
        const { s, text = '', files = [] } = JSON.parse((await body(req, 2e6)).toString());
        const st = state(s);
        if (st.running) return json(res, 409, { error: 'busy' });
        const content = [];
        for (const f of files) {
          const ext = path.extname(f).toLowerCase();
          if (!f.startsWith(cfg.workspace) || !fs.existsSync(f)) continue;
          if (IMG[ext] && fs.statSync(f).size < 4.5e6) content.push({ type: 'image', media_type: IMG[ext], data: fs.readFileSync(f).toString('base64') });
          else if (ext === '.pdf' && provider.supportsPdf && fs.statSync(f).size < 3e7) content.push({ type: 'pdf', data: fs.readFileSync(f).toString('base64') });
        }
        const list = files.length ? `\n\n[Attached files saved on this computer:\n${files.map(f => '- ' + f).join('\n')}]` : '';
        content.push({ type: 'text', text: (text || 'این فایل‌ها رو ببین.') + list });
        st.running = true; st.buf = []; st.abort = new AbortController();
        st.emit({ type: 'start' });
        st.agent.run(content, { signal: st.abort.signal })
          .catch(e => st.emit({ type: e.name === 'AbortError' ? 'stopped' : 'error', text: e.name === 'AbortError' ? 'متوقف شد' : String(e.message || e) }))
          .finally(() => { st.running = false; st.abort = null; st.agent.save(); st.emit({ type: 'idle' }); });
        return json(res, 200, { ok: 1 });
      }
      if (p === '/api/compact' && req.method === 'POST') {
        const { s } = JSON.parse((await body(req, 4096)).toString()); const st = state(s);
        if (st.running) return json(res, 409, { error: 'busy' });
        await st.agent.maybeCompact(undefined, true); return json(res, 200, { ok: 1 });
      }
      res.writeHead(404); res.end('not found');
    } catch (e) { try { json(res, 500, { error: String(e.message || e) }); } catch {} }
  });
  server.listen(port, host, () => { if (!quiet) console.log(`\n  ✦ Egent is running →  http://${host === '0.0.0.0' ? 'localhost' : host}:${server.address().port}\n`); });
  return server;
}

// light version of the history for the UI (no base64)
function slim(messages) {
  const out = [];
  for (const m of messages) {
    for (const b of m.content) {
      if (b.type === 'text' && b.text) out.push({ k: m.role === 'user' ? 'user' : 'ai', text: b.text });
      else if (b.type === 'image' && m.role === 'user') out.push({ k: 'user', text: '🖼️ (عکس)' });
      else if (b.type === 'pdf' && m.role === 'user') out.push({ k: 'user', text: '📄 (PDF)' });
      else if (b.type === 'tool_use') out.push({ k: 'tool', id: b.id, tool: b.name, input: b.input });
      else if (b.type === 'tool_result') { const t = out.find(x => x.k === 'tool' && x.id === b.tool_use_id); if (t) { t.ok = !b.is_error; t.preview = (typeof b.content === 'string' ? b.content : b.content.map(x => x.type === 'text' ? x.text : '[' + x.type + ']').join(' ')).slice(0, 1500); } }
    }
  }
  return out;
}
