#!/usr/bin/env node
// Egent command line:  egent            → chat in the terminal
//                      egent web        → web panel (http://127.0.0.1:3737)
//                      egent run "…"    → one job, then exit   (--yes = no questions)
//                      egent setup      → create/edit .env step by step
//                      egent doctor     → check everything works
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { loadConfig, ROOT, parseEnv } from '../src/config.js';

// Route API calls through HTTPS_PROXY (Node ≥ 22.21 / 24 understands NODE_USE_ENV_PROXY)
{
  const envFile = path.join(ROOT, '.env');
  const file = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
  const proxy = process.env.HTTPS_PROXY || file.HTTPS_PROXY;
  if (proxy && !process.env.NODE_USE_ENV_PROXY) {
    const env = { ...process.env, NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxy, HTTP_PROXY: process.env.HTTP_PROXY || file.HTTP_PROXY || proxy, NO_PROXY: process.env.NO_PROXY || 'localhost,127.0.0.1' };
    const p = spawn(process.execPath, ['--disable-warning=UNDICI-EHPA', ...process.argv.slice(1)], { stdio: 'inherit', env });
    p.on('exit', c => process.exit(c ?? 0));
    await new Promise(() => {});
  }
}

const C = { gold: s => `\x1b[38;5;179m${s}\x1b[0m`, dim: s => `\x1b[2m${s}\x1b[0m`, red: s => `\x1b[31m${s}\x1b[0m`, green: s => `\x1b[32m${s}\x1b[0m`, bold: s => `\x1b[1m${s}\x1b[0m` };
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : '';
const flag = f => argv.includes(f);

if (cmd === 'setup') await setup();
else if (cmd === 'doctor') await doctor();
else if (cmd === 'web' || cmd === 'serve') {
  const cfg = loadConfig();
  const { startServer } = await import('../src/server.js');
  startServer(cfg);
  if (!flag('--no-open')) openBrowser(`http://127.0.0.1:${cfg.port}`);
} else if (cmd === 'run' || flag('-p')) {
  const text = cmd === 'run' ? argv.slice(1).filter(a => !a.startsWith('--')).join(' ') : argv[argv.indexOf('-p') + 1];
  const cfg = loadConfig(flag('--yes') ? { MODE: 'auto' } : {});
  const { Agent } = await import('../src/agent.js');
  const agent = new Agent(cfg, { emit: printer(), approve: null });
  try { await agent.run(text); process.stdout.write('\n'); } catch (e) { console.error(C.red('\n' + e.message)); process.exit(1); }
} else if (cmd === 'help' || flag('-h') || flag('--help')) {
  console.log(`
  ${C.gold('Egent')} — ایجنت هوشمند یاسین خودرو

  egent              گفتگو در ترمینال
  egent web          پنل وب  (http://127.0.0.1:3737)
  egent run "کار"    یک کار رو انجام بده و تمام   (--yes یعنی بدون پرسیدن)
  egent setup        تنظیم کلید API و رمز سایت
  egent doctor       بررسی سلامت همه‌چیز
`);
} else await repl();

// ───────────────────────── terminal chat ─────────────────────────
function printer() {
  let inText = false;
  return e => {
    if (e.sub && e.type !== 'tool_start') return;
    if (e.type === 'text') { if (!inText) { process.stdout.write('\n' + C.gold('● ')); inText = true; } process.stdout.write(e.text); }
    else if (e.type === 'turn_end') { if (inText) process.stdout.write('\n'); inText = false; }
    else if (e.type === 'tool_start') { const a = e.input || {}; const arg = a.path || a.command || a.query || a.url || a.pattern || a.id || a.description || a.action || (a.car && (a.car.title || a.car.id)) || ''; process.stdout.write(C.dim(`${e.sub ? '    ↳ ' : '  ⚙ '}${e.tool} ${String(arg).slice(0, 110)}\n`)); }
    else if (e.type === 'tool_end' && !e.ok) process.stdout.write(C.red(`    ✕ ${String(e.preview).split('\n')[0].slice(0, 160)}\n`));
    else if (e.type === 'todos') process.stdout.write(C.dim(e.todos.map(t => `  ${t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '◐' : '○'} ${t.content}`).join('\n') + '\n'));
    else if (e.type === 'notice') process.stdout.write(C.dim(`  … ${e.text}\n`));
  };
}

async function repl() {
  const cfg = loadConfig();
  const { Agent, listSessions } = await import('../src/agent.js');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  const lines = []; let waiting = null, closed = false;
  rl.on('line', l => { if (waiting) { const w = waiting; waiting = null; w(l); } else lines.push(l); });
  rl.on('close', () => { closed = true; if (waiting) waiting('/exit'); });
  const ask = q => { process.stdout.write(q); if (lines.length) return Promise.resolve(lines.shift()); if (closed) return Promise.resolve('/exit'); return new Promise(r => { waiting = r; }); };
  const approve = async ({ tool, input, risk }) => {
    const show = tool === 'run_command' ? input.command : JSON.stringify(input).slice(0, 400);
    const a = (await ask(C.gold(`\n  ؟ اجازه برای ${tool} [${risk}]: `) + C.dim(show) + C.gold('\n    (y = بله / a = همیشه / n = نه) › '))).trim().toLowerCase();
    return a === 'a' ? 'always' : a === 'y' || a === 'yes' || a === 'بله' ? 'yes' : 'no';
  };
  let agent = new Agent(cfg, { emit: printer(), approve });
  let ac = null;
  rl.on('SIGINT', () => { if (ac) { ac.abort(); } else { rl.close(); process.exit(0); } });
  console.log(`\n  ${C.gold(C.bold('EGENT'))} ${C.dim('· ' + cfg.model + ' · mode: ' + agent.mode + ' · /help')}\n`);
  if (!cfg.apiKey && !/localhost|127\.0\.0\.1/.test(cfg.baseUrl)) console.log(C.red('  کلید API تنظیم نشده — اول بزن:  egent setup\n'));
  while (true) {
    const line = (await ask(C.gold('› '))).trim();
    if (!line) continue;
    if (line === '/exit' || line === '/quit') break;
    if (line === '/help') { console.log(C.dim('  /new گفتگوی تازه · /mode ask|auto-edit|auto · /sessions · /resume <id> · /compact · /exit · Ctrl+C = توقف')); continue; }
    if (line === '/new') { agent = new Agent(cfg, { emit: printer(), approve }); console.log(C.dim('  گفتگوی تازه')); continue; }
    if (line.startsWith('/mode')) { const m = line.split(/\s+/)[1]; if (['ask', 'auto-edit', 'auto'].includes(m)) agent.mode = m; console.log(C.dim('  mode: ' + agent.mode)); continue; }
    if (line === '/sessions') { for (const s of listSessions(cfg).slice(0, 15)) console.log(C.dim(`  ${s.id}  ${s.title}`)); continue; }
    if (line.startsWith('/resume')) { try { agent = Agent.load(cfg, line.split(/\s+/)[1], { emit: printer(), approve }); console.log(C.dim('  ادامهٔ ' + agent.session.title)); } catch { console.log(C.red('  پیدا نشد')); } continue; }
    if (line === '/compact') { await agent.maybeCompact(undefined, true); console.log(C.dim('  خلاصه شد')); continue; }
    ac = new AbortController();
    try { await agent.run(line, { signal: ac.signal }); }
    catch (e) { console.log(e.name === 'AbortError' ? C.dim('\n  ⏹ متوقف شد') : C.red('\n  ' + e.message)); }
    ac = null; console.log('');
  }
  rl.close(); process.exit(0);
}

// ───────────────────────── setup & doctor ─────────────────────────
async function setup() {
  const envFile = path.join(ROOT, '.env');
  const base = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const cur = parseEnv(base);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q, d = '') => new Promise(r => rl.question(`${q}${d ? C.dim(` [${d}]`) : ''}: `, a => r(a.trim() || d)));
  const orig = rl._writeToOutput?.bind(rl); let muted = false;
  rl._writeToOutput = s => { if (muted && !/[\r\n]/.test(s)) rl.output.write('*'.repeat(s.length ? 1 : 0)); else rl.output.write(s); };
  const secret = (q, has) => new Promise(r => {
    rl.question(`${q}${has ? C.dim(' [Enter = همون قبلی]') : ''}: `, a => { muted = false; r(a.trim()); });
    muted = true;
  });
  void orig;
  console.log(C.gold('\n  تنظیم Egent') + C.dim('  (این اطلاعات فقط روی همین کامپیوتر در فایل .env می‌مونه)\n'));
  const v = {};
  v.PROVIDER = await ask('  مدل از کجا؟  anthropic (Claude) / openai (OpenAI, OpenRouter, Ollama…)', cur.PROVIDER || 'anthropic');
  v.MODEL = await ask('  اسم مدل', cur.MODEL || (v.PROVIDER === 'anthropic' ? 'claude-opus-5-5' : 'gpt-4.1'));
  v.BASE_URL = await ask('  آدرس API (خالی = پیش‌فرض)', cur.BASE_URL || '');
  const k = await secret('  کلید API', !!cur.API_KEY); v.API_KEY = k || cur.API_KEY || '';
  v.HTTPS_PROXY = await ask('  پروکسی (مثلاً http://127.0.0.1:10809، خالی = ندارم)', cur.HTTPS_PROXY || '');
  v.SITE_URL = await ask('  آدرس سایت', cur.SITE_URL || 'https://yasinkhodro.com');
  v.SITE_USER = await ask('  نام کاربری پنل سایت', cur.SITE_USER || '');
  const sp = await secret('  رمز پنل سایت', !!cur.SITE_PASS); v.SITE_PASS = sp || cur.SITE_PASS || '';
  v.SITE_REPO = await ask('  مسیر سورس سایت روی این کامپیوتر (اختیاری)', cur.SITE_REPO || '');
  v.MODE = await ask('  سطح اجازه: ask / auto-edit / auto', cur.MODE || 'ask');
  rl.close();
  let text = base;
  for (const [key, val] of Object.entries(v)) {
    const line = `${key}=${val}`;
    text = new RegExp(`^#?\\s*${key}=.*$`, 'm').test(text) ? text.replace(new RegExp(`^#?\\s*${key}=.*$`, 'm'), line) : text + `\n${line}`;
  }
  fs.writeFileSync(envFile, text, { mode: 0o600 });
  console.log(C.green('\n  ✓ ذخیره شد.') + ' حالا بزن:  ' + C.gold('egent doctor') + '  بعد  ' + C.gold('egent web') + '\n');
}

async function doctor() {
  const cfg = loadConfig();
  const ok = (b, t, h = '') => console.log(`  ${b ? C.green('✓') : C.red('✕')} ${t}${!b && h ? C.dim('  → ' + h) : ''}`);
  console.log(C.gold('\n  بررسی Egent\n'));
  const [maj, min] = process.versions.node.split('.').map(Number);
  ok(maj >= 20, `Node.js ${process.versions.node}`, 'نسخه ۲۰ یا بالاتر نصب کن (nodejs.org)');
  if (cfg.proxy) ok(maj > 22 || (maj === 22 && min >= 21), 'پشتیبانی از پروکسی', 'برای پروکسی Node 22.21+ یا 24 لازمه، یا VPN رو روی حالت TUN بذار');
  ok(fs.existsSync(path.join(ROOT, '.env')), 'فایل .env', 'egent setup');
  ok(!!cfg.apiKey || /localhost|127\.0\.0\.1/.test(cfg.baseUrl), 'کلید API', 'egent setup');
  try {
    const { makeProvider } = await import('../src/providers/index.js');
    const r = await makeProvider(cfg).stream({ system: 'Reply with one word.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Say OK' }] }], tools: [], maxTokens: 20 });
    ok(true, `اتصال به مدل ${cfg.model}: ${r.content.map(b => b.text || '').join('').trim().slice(0, 30)}`);
  } catch (e) { ok(false, 'اتصال به مدل: ' + e.message.slice(0, 160), 'کلید/مدل/پروکسی رو چک کن'); }
  if (cfg.siteUser) {
    try {
      const { SiteClient } = await import('../src/tools/site.js');
      const s = new SiteClient(cfg); await s.login(); const d = await s.data();
      ok(true, `ورود به سایت ${cfg.siteUrl} — ${d.cars?.length || 0} ماشین`);
    } catch (e) { ok(false, 'ورود به سایت: ' + e.message.slice(0, 160)); }
  } else ok(false, 'رمز سایت', 'egent setup');
  if (cfg.siteRepo) ok(fs.existsSync(path.join(cfg.siteRepo, 'app', 'lib.php')), 'سورس سایت ' + cfg.siteRepo, 'مسیر SITE_REPO درست نیست');
  console.log('');
}

function openBrowser(url) {
  const c = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(c[0], c[1], { stdio: 'ignore', detached: true }).unref(); } catch {}
}
