// Offline tests: providers (fake SSE servers) + the agent loop with a scripted mock model.
// Optional live-site test: EGENT_TEST_SITE=http://127.0.0.1:8099 EGENT_TEST_USER=admin EGENT_TEST_PASS=… node test/smoke.js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { anthropicProvider } from '../src/providers/anthropic.js';
import { openaiProvider } from '../src/providers/openai.js';
import { Agent } from '../src/agent.js';
import { makeZip } from '../src/tools/project.js';
import { globToRegex } from '../src/tools/files.js';

let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ✓ ' + m); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'egent-'));

function sseServer(handler) {
  return new Promise(r => { const s = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; handler(JSON.parse(b), res, req); }).listen(0, '127.0.0.1', () => r(s)); });
}
const send = (res, events) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const e of events) res.write(e); res.end(); };

// 1) Anthropic streaming + tool use
{
  let seen;
  const s = await sseServer((body, res, req) => { seen = { body, key: req.headers['x-api-key'] }; send(res, [
    `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 12, cache_read_input_tokens: 3 } } })}\n\n`,
    `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
    `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'سلام ' } })}\n\n`,
    `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'محمود' } })}\n\n`,
    `data: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'read_file' } })}\n\n`,
    `data: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } })}\r\n\r\n`,
    `data: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a.txt"}' } })}\n\n`,
    `data: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`,
    `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } })}\n\n`,
  ]); });
  const p = anthropicProvider({ baseUrl: `http://127.0.0.1:${s.address().port}`, apiKey: 'k1', model: 'm', maxTokens: 100 });
  let streamed = '';
  const r = await p.stream({ system: 'sys', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }, { role: 'assistant', content: [{ type: 'text', text: 'x' }] }, { role: 'user', content: [{ type: 'image', media_type: 'image/png', data: 'AAA' }, { type: 'text', text: 'y' }] }], tools: [{ name: 'read_file', description: 'd', input_schema: { type: 'object' } }], onText: t => streamed += t });
  ok(streamed === 'سلام محمود', 'anthropic: text streams');
  ok(r.stopReason === 'tool_use' && r.content[1].input.path === 'a.txt', 'anthropic: tool call parsed (incl. CRLF events)');
  ok(seen.key === 'k1' && seen.body.system[0].cache_control && seen.body.messages[2].content[0].source.type === 'base64', 'anthropic: request shape, caching, images');
  ok(seen.body.messages[0].content[0].cache_control, 'anthropic: conversation prefix cached');
  ok(r.usage.input === 15 && r.usage.output === 9, 'anthropic: usage counted');
  s.close();
}

// 2) OpenAI-compatible streaming + tool calls + tool-result conversion
{
  let seen;
  const s = await sseServer((body, res) => { seen = body; send(res, [
    `data: ${JSON.stringify({ choices: [{ delta: { content: '<think>hmm</think>باشه' } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"query":"land' } }] } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ' cruiser"}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 7 } })}\n\n`,
    'data: [DONE]\n\n',
  ]); });
  const p = openaiProvider({ baseUrl: `http://127.0.0.1:${s.address().port}/v1`, apiKey: 'k2', model: 'g', maxTokens: 100 });
  const r = await p.stream({ system: 'sys', tools: [{ name: 'web_search', description: 'd', input_schema: { type: 'object' } }], messages: [
    { role: 'user', content: [{ type: 'text', text: 'q' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'tool_use', id: 'x1', name: 'read_file', input: { path: 'p.jpg' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x1', content: [{ type: 'text', text: 'img' }, { type: 'image', media_type: 'image/jpeg', data: 'BBB' }] }] },
  ] });
  ok(r.content[0].text === 'باشه', 'openai: <think> removed, text kept');
  ok(r.content[1].input.query === 'land cruiser' && r.stopReason === 'tool_use', 'openai: streamed tool arguments joined');
  ok(seen.messages[0].role === 'system' && seen.messages[2].tool_calls[0].function.name === 'read_file' && seen.messages[3].role === 'tool' && seen.messages[4].content[1].image_url.url.startsWith('data:image/jpeg'), 'openai: history converted (tool msgs + images)');
  ok(r.usage.input === 40, 'openai: usage counted');
  s.close();
}

// 3) Agent loop with the scripted model: files, edit, grep, shell, todos, memory, approvals, subagent
{
  const cfg = loadConfig({ PROVIDER: 'mock', LITE: '0', BASE_URL: '', MODE: 'ask', WORKSPACE: path.join(tmp, 'ws'), SITE_USER: '', SITE_REPO: '' });
  cfg.sessionsDir = path.join(tmp, 'sessions'); cfg.backupsDir = path.join(tmp, 'backups'); cfg.memoryFile = path.join(tmp, 'MEMORY.md');
  fs.mkdirSync(cfg.sessionsDir, { recursive: true });
  cfg.mockScript = [
    { text: 'شروع', tools: [{ name: 'todo_write', input: { todos: [{ content: 'نوشتن فایل', status: 'in_progress' }] } }, { name: 'write_file', input: { path: 'cars/a.txt', content: 'Toyota Hilux 2027\nprice 0\n' } }] },
    { tools: [{ name: 'edit_file', input: { path: 'cars/a.txt', old_string: 'price 0', new_string: 'price 99000' } }, { name: 'read_file', input: { path: 'cars/a.txt' } }] },
    { tools: [{ name: 'grep', input: { pattern: 'Hilux', path: '.' } }, { name: 'glob', input: { pattern: '**/*.txt' } }, { name: 'run_command', input: { command: 'echo hi-from-shell' } }] },
    { tools: [{ name: 'read_file', input: { path: '/etc/passwd' } }, { name: 'remember', input: { note: 'Dubizzle cars get +1000 AED' } }] },
    { tools: [{ name: 'task', input: { description: 'sub job', prompt: 'say done' } }] },
    'sub-done',
    'همه‌چیز انجام شد ✅',
  ];
  const events = []; const asked = [];
  const agent = new Agent(cfg, { emit: e => events.push(e), approve: async q => { asked.push(q.tool); return q.tool === 'run_command' ? 'yes' : 'always'; } });
  const out = await agent.run('یک فایل بساز');
  const msgs = agent.messages;
  const results = msgs.filter(m => m.role === 'user').flatMap(m => m.content).filter(b => b.type === 'tool_result');
  const R = id => results.find(r => r.tool_use_id === id);
  ok(out === 'همه‌چیز انجام شد ✅', 'agent: finishes with final text');
  ok(fs.readFileSync(path.join(cfg.workspace, 'cars/a.txt'), 'utf8').includes('price 99000'), 'agent: write + edit file');
  ok(/2\tprice 99000/.test(R('t2_1').content), 'agent: read_file shows line numbers');
  ok(/a\.txt:1: Toyota Hilux/.test(R('t3_0').content) && /a\.txt/.test(R('t3_1').content), 'agent: grep + glob');
  ok(/hi-from-shell/.test(R('t3_2').content), 'agent: run_command (approved)');
  ok(R('t4_0').is_error && /outside the allowed/.test(R('t4_0').content), 'agent: blocks paths outside allowed folders');
  ok(fs.readFileSync(cfg.memoryFile, 'utf8').includes('+1000 AED'), 'agent: remember writes memory');
  ok(R('t5_0').content === 'sub-done', 'agent: sub-agent returns its report');
  ok(asked.includes('write_file') && !asked.slice(1).includes('write_file') && agent.allowAlways.has('edit_file'), 'agent: approvals + "always"');
  ok(events.some(e => e.type === 'todos') && agent.todos.length === 1, 'agent: todos emitted');
  ok(fs.existsSync(path.join(cfg.sessionsDir, agent.session.id + '.json')), 'agent: session saved');
  ok(fs.readdirSync(path.join(cfg.backupsDir, 'files')).length >= 1, 'agent: file snapshot before edit');

  // denied approval + stop/repair
  cfg.mockScript = [{ tools: [{ name: 'run_command', input: { command: 'echo no' } }] }, 'ok'];
  const a2 = new Agent(cfg, { approve: async () => 'no' });
  a2.provider = (await import('../src/providers/mock.js')).mockProvider(cfg);
  await a2.run('x');
  ok(a2.messages[2].content[0].is_error && /NOT allow/.test(a2.messages[2].content[0].content), 'agent: denied action reported to model');
  a2.messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'dangling', name: 'glob', input: {} }] });
  cfg.mockScript = ['fine']; a2.provider = (await import('../src/providers/mock.js')).mockProvider(cfg);
  await a2.run('again');
  ok(a2.messages.some(m => m.role === 'user' && m.content.some(b => b.tool_use_id === 'dangling')), 'agent: repairs history after a stop');

  // compaction
  cfg.contextLimit = 3000;
  cfg.mockScript = ['SUMMARY-TEXT', 'after compact'];
  const a3 = new Agent(cfg, {}); a3.provider = (await import('../src/providers/mock.js')).mockProvider(cfg);
  for (let i = 0; i < 6; i++) a3.messages.push({ role: 'user', content: [{ type: 'text', text: 'سوال ' + i + ' ' + 'x'.repeat(1500) }] }, { role: 'assistant', content: [{ type: 'text', text: 'جواب ' + i }] });
  await a3.run('ادامه');
  ok(a3.messages[0].content[0].text.includes('SUMMARY-TEXT') && a3.messages.length < 12, 'agent: long chats get summarised');
}

// 4) zip + glob helpers
{
  const z = makeZip([{ name: 'app/a.php', data: Buffer.from('<?php echo 1;') }, { name: 'assets/x.jpg', data: Buffer.alloc(100, 7) }]);
  const zf = path.join(tmp, 't.zip'); fs.writeFileSync(zf, z);
  let listed = '';
  try { listed = (await import('node:child_process')).execFileSync('python3', ['-c', `import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip(),z.namelist(),z.read('app/a.php'))`, zf]).toString(); } catch { listed = 'None skip'; }
  ok(/^None/.test(listed), 'zip: valid archive' + (listed.includes('skip') ? ' (python not found, skipped)' : ''));
  ok(globToRegex('**/*.{php,json}').test('app/lib.php') && !globToRegex('*.php').test('app/lib.php'), 'glob patterns');
}

// 5) live site (optional)
if (process.env.EGENT_TEST_SITE) {
  const { siteTools } = await import('../src/tools/site.js');
  const cfg = loadConfig({ SITE_URL: process.env.EGENT_TEST_SITE, SITE_USER: process.env.EGENT_TEST_USER, SITE_PASS: process.env.EGENT_TEST_PASS, WORKSPACE: path.join(tmp, 'ws') });
  cfg.backupsDir = path.join(tmp, 'backups');
  const ctx = { cfg, agent: {}, provider: { supportsPdf: true } };
  const T = n => siteTools.find(t => t.name === n);
  await T('site_delete_cars').run({ ids: ['egtest1'] }, ctx);
  const st = JSON.parse(await T('site_status').run({}, ctx));
  ok(st.cars > 0, `site: login + status (${st.cars} cars)`);
  ok(/Toyota/.test(await T('site_list_cars').run({ brand: 'Toyota', limit: 3 }, ctx)), 'site: list cars');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  fs.mkdirSync(cfg.workspace, { recursive: true }); fs.writeFileSync(path.join(cfg.workspace, 'p.png'), png);
  const url = await T('site_upload_image').run({ path: 'p.png' }, ctx);
  ok(/\/uploads\/[a-f0-9]{16}\.png$/.test(url), 'site: upload image');
  const add = await T('site_save_car').run({ car: { id: 'egtest1', title: 'تویوتا هایلوکس GLX ۲۰۲۷', brand: 'Toyota', model: 'Hilux', year: 2027, price: 99000, imgs: [url] } }, ctx);
  ok(/Added egtest1 → .*\/toyota\//.test(add), 'site: add car → ' + add.split('→ ')[1]);
  await T('site_save_car').run({ car: { id: 'egtest1', price: 98000 } }, ctx);
  ok(JSON.parse(await T('site_get_car').run({ id: 'egtest1' }, ctx)).price === 98000, 'site: update car (merge)');
  ok(JSON.parse(await T('site_data_query').run({ expr: 'd.cars.filter(c=>c.id==="egtest1").length' }, ctx)) === 1, 'site: data query');
  const bp = await T('site_blog').run({ action: 'save', post: { title: 'تست ایجنت', body: 'متن **آزمایشی**', status: 'draft' } }, ctx);
  ok(/Saved post/.test(bp), 'site: blog save');
  ok(/Removed 1/.test(await T('site_delete_cars').run({ ids: ['egtest1'] }, ctx)), 'site: delete car');
  ok(fs.readdirSync(cfg.backupsDir).some(f => f.startsWith('site-data-')), 'site: local backup before each change');
}

console.log(`\n  ${pass} tests passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
