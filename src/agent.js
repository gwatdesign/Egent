// The agent loop: model ↔ tools, permissions, todos, memory, sub-agents, context compaction, sessions.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeProvider } from './providers/index.js';
import { buildSystemPrompt } from './prompt.js';
import { fileTools } from './tools/files.js';
import { shellTools } from './tools/shell.js';
import { webTools } from './tools/web.js';
import { siteTools } from './tools/site.js';
import { projectTools } from './tools/project.js';

export const RISK_LABEL = { read: 'خواندن', edit: 'تغییر فایل', exec: 'اجرای دستور', site: 'تغییر سایت زنده' };

const agentTools = [
  {
    name: 'todo_write',
    risk: 'read',
    description: 'Write/replace your task list for the current job (the owner sees it live). Keep exactly one item in_progress while working. Statuses: pending | in_progress | completed.',
    input_schema: { type: 'object', properties: { todos: { type: 'array', items: { type: 'object', properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, required: ['content', 'status'] } } }, required: ['todos'] },
    async run({ todos }, ctx) {
      ctx.agent.todos = todos; ctx.emit?.({ type: 'todos', todos });
      return 'Todo list updated:\n' + todos.map(t => `[${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '>' : ' '}] ${t.content}`).join('\n');
    },
  },
  {
    name: 'remember',
    risk: 'read',
    description: 'Save a durable fact/preference/rule to long-term memory (memory/MEMORY.md), or remove one with action "forget" (give the exact line text). Only save what the owner said or confirmed.',
    input_schema: { type: 'object', properties: { note: { type: 'string' }, action: { type: 'string', enum: ['save', 'forget'] } }, required: ['note'] },
    async run({ note, action = 'save' }, ctx) {
      const f = ctx.cfg.memoryFile; const cur = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '# Egent memory\n';
      if (action === 'forget') { const lines = cur.split('\n'); const kept = lines.filter(l => !l.includes(note.trim())); fs.writeFileSync(f, kept.join('\n')); return `Removed ${lines.length - kept.length} line(s).`; }
      const line = `- ${note.replace(/\n+/g, ' ').trim()} (${new Date().toISOString().slice(0, 10)})`;
      if (cur.includes(note.trim())) return 'Already in memory.';
      fs.writeFileSync(f, cur.replace(/\n*$/, '\n') + line + '\n'); return 'Saved to memory.';
    },
  },
  {
    name: 'task',
    risk: 'read',
    description: 'Give an independent sub-job to a sub-agent with a fresh context (it has the same tools except task). Describe the job fully: goal, inputs, what to return. Returns its final report. Good for research across many pages, checking many listings, drafting several posts in parallel.',
    input_schema: { type: 'object', properties: { description: { type: 'string', description: '3-6 word title' }, prompt: { type: 'string' } }, required: ['description', 'prompt'] },
    async run({ description, prompt }, ctx) {
      const sub = new Agent(ctx.cfg, { provider: ctx.provider, approve: ctx.agent.approve, emit: e => ctx.emit?.({ ...e, sub: description }), depth: (ctx.agent.depth || 0) + 1, persist: false, model: ctx.cfg.smallModel || undefined });
      sub.allowAlways = ctx.agent.allowAlways; sub.mode = ctx.agent.mode;
      const text = await sub.run(prompt, { signal: ctx.signal });
      return text || '(sub-agent returned nothing)';
    },
  },
];

const LITE_TOOLS = ['read_file', 'write_file', 'edit_file', 'list_dir', 'run_command', 'web_search', 'web_fetch', 'site_status', 'site_list_cars', 'site_get_car', 'site_save_car', 'site_upload_image', 'site_blog', 'todo_write', 'remember'];

export const ALL_TOOLS = [...fileTools, ...shellTools, ...webTools, ...siteTools, ...projectTools, ...agentTools];

const estimate = msgs => Math.round(JSON.stringify(msgs).replace(/"data":"[A-Za-z0-9+/=]{200,}"/g, '"data":"' + 'x'.repeat(6000) + '"').length / 3.2);

export class Agent {
  constructor(cfg, { provider, emit, approve, session, depth = 0, persist = true, model } = {}) {
    this.cfg = cfg;
    this.provider = provider || makeProvider(cfg);
    this.emit = emit || (() => {});
    this.approve = approve; // async ({tool, input, risk}) → 'yes' | 'no' | 'always'
    this.depth = depth; this.persist = persist; this.model = model;
    this.mode = cfg.mode;
    this.allowAlways = new Set();
    this.tools = depth ? ALL_TOOLS.filter(t => t.name !== 'task') : ALL_TOOLS;
    if (cfg.lite) this.tools = this.tools.filter(t => LITE_TOOLS.includes(t.name)).map(t => ({ ...t, description: t.description.split(/(?<=\.)\s/)[0] }));
    this.todos = [];
    this.usage = { input: 0, output: 0 };
    this.session = session || { id: newId(), title: '', created: Date.now(), messages: [] };
    this.messages = this.session.messages;
    if (this.session.todos) this.todos = this.session.todos;
  }

  static load(cfg, id, opts) {
    const s = JSON.parse(fs.readFileSync(path.join(cfg.sessionsDir, id + '.json'), 'utf8'));
    return new Agent(cfg, { ...opts, session: s });
  }

  save() {
    if (!this.persist) return;
    this.session.updated = Date.now(); this.session.todos = this.todos; this.session.usage = this.usage;
    fs.writeFileSync(path.join(this.cfg.sessionsDir, this.session.id + '.json'), JSON.stringify(this.session));
  }

  snapshot(abs) {
    try {
      const dir = path.join(this.cfg.backupsDir, 'files'); fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(abs, path.join(dir, `${Date.now()}-${path.basename(abs)}`));
    } catch {}
  }

  needsApproval(tool, input) {
    if (tool.risk === 'read' || tool.readOnly?.(input)) return false;
    if (this.mode === 'auto') return false;
    if (this.mode === 'auto-edit' && tool.risk === 'edit') return false;
    return !this.allowAlways.has(tool.name);
  }

  async runTool(block, signal) {
    const tool = this.tools.find(t => t.name === block.name);
    const done = (content, is_error = false) => ({ type: 'tool_result', tool_use_id: block.id, content, is_error });
    if (!tool) return done(`Unknown tool ${block.name}`, true);
    if (block.input?._raw !== undefined) return done('Your tool input was not valid JSON. Send it again.', true);
    if (this.needsApproval(tool, block.input)) {
      if (!this.approve) return done('Not allowed in this mode (no one to approve). Tell the owner what you wanted to do.', true);
      this.emit({ type: 'approval', id: block.id, tool: tool.name, input: block.input, risk: tool.risk });
      const ans = await this.approve({ id: block.id, tool: tool.name, input: block.input, risk: tool.risk });
      if (ans === 'always') this.allowAlways.add(tool.name);
      if (ans === 'no' || !ans) return done('The owner did NOT allow this action. Do not retry it; ask him or choose another way.', true);
    }
    this.emit({ type: 'tool_start', id: block.id, tool: tool.name, input: block.input });
    const t0 = Date.now();
    try {
      let out = await tool.run(block.input || {}, { cfg: this.cfg, provider: this.provider, signal, emit: this.emit, agent: this, snapshot: f => this.snapshot(f) });
      if (typeof out !== 'string' && !Array.isArray(out)) out = JSON.stringify(out);
      if (typeof out === 'string' && out.length > 100000) out = out.slice(0, 60000) + `\n…[${out.length - 90000} chars cut]…\n` + out.slice(-30000);
      this.emit({ type: 'tool_end', id: block.id, tool: tool.name, ok: true, ms: Date.now() - t0, preview: preview(out) });
      return done(out);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      this.emit({ type: 'tool_end', id: block.id, tool: tool.name, ok: false, ms: Date.now() - t0, preview: e.message });
      return done('Error: ' + e.message, true);
    }
  }

  // user: string or content blocks. Returns the final text.
  async run(user, { signal } = {}) {
    const content = typeof user === 'string' ? [{ type: 'text', text: user }] : user;
    // repair after a stop in the middle of a tool call
    const last = this.messages[this.messages.length - 1];
    if (last?.role === 'assistant') {
      const pending = last.content.filter(b => b.type === 'tool_use');
      if (pending.length) this.messages.push({ role: 'user', content: pending.map(b => ({ type: 'tool_result', tool_use_id: b.id, content: 'Stopped by the owner.', is_error: true })) });
    }
    const prev = this.messages[this.messages.length - 1];
    if (prev?.role === 'user') prev.content.push(...content); else this.messages.push({ role: 'user', content });
    if (!this.session.title) this.session.title = (content.find(b => b.type === 'text')?.text || 'گفتگو').slice(0, 60);
    this.save();
    let finalText = ''; let nudges = 0;
    for (let step = 0; step < 250; step++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      await this.maybeCompact(signal);
      const system = buildSystemPrompt(this.cfg, this.depth ? '# You are a sub-agent\nDo the job you were given completely and autonomously, then reply with a clear, complete report (facts, links, file paths). The owner does not see your messages directly.' : '');
      this.emit({ type: 'thinking' });
      const r = await this.provider.stream({
        system, messages: this.messages, tools: this.tools, model: this.model, signal,
        onText: t => this.emit({ type: 'text', text: t }),
        onRetry: (e, wait) => this.emit({ type: 'notice', text: `مشکل موقت در اتصال به مدل (${String(e.message).slice(0, 80)}) — تلاش دوباره تا ${Math.round(wait / 1000)} ثانیه دیگر` }),
      });
      this.usage.input += r.usage?.input || 0; this.usage.output += r.usage?.output || 0;
      this.emit({ type: 'usage', usage: this.usage, last: r.usage });
      if (!r.content.length) r.content.push({ type: 'text', text: '…' });
      this.messages.push({ role: 'assistant', content: r.content });
      this.emit({ type: 'turn_end' });
      const calls = r.content.filter(b => b.type === 'tool_use');
      const text = r.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
      if (text) finalText = text;
      if (!calls.length) {
        if (r.stopReason === 'max_tokens' && nudges++ < 3) { this.messages.push({ role: 'user', content: [{ type: 'text', text: 'Continue exactly where you stopped.' }] }); continue; }
        break;
      }
      // read-only tools run in parallel; anything that changes things runs one by one
      // (consecutive read-only calls run together, in order with the others)
      const results = [];
      const isRO = c => { const t = this.tools.find(x => x.name === c.name); return t && (t.risk === 'read' || t.readOnly?.(c.input)) && !['todo_write', 'remember'].includes(t.name); };
      for (let i = 0; i < calls.length;) {
        if (isRO(calls[i])) { let j = i; while (j < calls.length && isRO(calls[j])) j++; results.push(...await Promise.all(calls.slice(i, j).map(c => this.runTool(c, signal)))); i = j; }
        else results.push(await this.runTool(calls[i++], signal));
      }
      this.messages.push({ role: 'user', content: results });
      this.save();
    }
    this.save();
    this.emit({ type: 'done', text: finalText });
    return finalText;
  }

  // When the conversation gets long, summarise the older part so the agent can keep going.
  async maybeCompact(signal, force = false) {
    const est = estimate(this.messages);
    if (!force && est < this.cfg.contextLimit * 0.72) return;
    // keep the last ~6 exchanges; cut at a plain user message so tool_use/tool_result pairs stay together
    let cut = -1, users = 0;
    for (let i = this.messages.length - 1; i > 0; i--) {
      const m = this.messages[i];
      if (m.role === 'user' && !m.content.some(b => b.type === 'tool_result')) { cut = i; if (++users >= 3) break; }
    }
    if (cut <= 1) { // one giant turn: shrink old tool results instead
      for (const m of this.messages.slice(0, -6)) for (const b of m.content) if (b.type === 'tool_result' && typeof b.content !== 'string') b.content = '[old image/file output removed to save space]';
      else if (b.type === 'tool_result' && b.content.length > 3000) b.content = b.content.slice(0, 1500) + '\n…[old output shortened]';
      return;
    }
    this.emit({ type: 'notice', text: 'گفتگو طولانی شد — خلاصه‌سازی بخش‌های قدیمی…' });
    const old = this.messages.slice(0, cut);
    const transcript = old.map(m => `${m.role.toUpperCase()}: ` + m.content.map(b => b.type === 'text' ? b.text : b.type === 'tool_use' ? `[tool ${b.name} ${JSON.stringify(b.input).slice(0, 400)}]` : b.type === 'tool_result' ? `[result ${(typeof b.content === 'string' ? b.content : '(media)').slice(0, 800)}]` : `[${b.type}]`).join('\n')).join('\n\n');
    const r = await this.provider.stream({
      system: 'You compress agent conversations. Write a dense summary that lets the agent continue seamlessly: the owner\'s requests (quote key wording), decisions, facts found (ids, prices, links, file paths), what is done, what is pending, and errors to avoid. Keep Persian quotes in Persian.',
      messages: [{ role: 'user', content: [{ type: 'text', text: transcript.slice(-400000) }] }], tools: [], model: this.cfg.smallModel || undefined, maxTokens: 6000, signal,
    });
    const summary = r.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    this.messages.splice(0, cut, { role: 'user', content: [{ type: 'text', text: '[Summary of the earlier part of this conversation]\n' + summary }] }, { role: 'assistant', content: [{ type: 'text', text: 'باشه، ادامه می‌دم.' }] });
    this.save();
  }
}

export function newId() { return new Date().toISOString().slice(0, 10) + '-' + crypto.randomBytes(3).toString('hex'); }

function preview(out) {
  if (typeof out === 'string') return out.slice(0, 1500);
  return out.map(b => b.type === 'text' ? b.text : `[${b.type}]`).join(' ').slice(0, 1500);
}

export function listSessions(cfg) {
  return fs.readdirSync(cfg.sessionsDir).filter(f => f.endsWith('.json')).map(f => {
    try { const s = JSON.parse(fs.readFileSync(path.join(cfg.sessionsDir, f), 'utf8')); return { id: s.id, title: s.title, updated: s.updated || s.created }; } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.updated - a.updated);
}
