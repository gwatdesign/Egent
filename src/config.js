// Loads settings from .env (zero dependencies) and exposes one config object.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[k] = v;
  }
  return out;
}

export function loadConfig(overrides = {}) {
  const envFile = path.join(ROOT, '.env');
  const file = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
  const g = (k, d = '') => (overrides[k] ?? process.env['EGENT_' + k] ?? file[k] ?? process.env[k] ?? d);
  const provider = String(g('PROVIDER', 'anthropic')).toLowerCase();
  const cfg = {
    provider,
    model: g('MODEL', provider === 'anthropic' ? 'claude-opus-5-5' : 'gpt-4.1'),
    smallModel: g('SMALL_MODEL', ''),
    apiKey: g('API_KEY', provider === 'anthropic' ? (process.env.ANTHROPIC_API_KEY || '') : (process.env.OPENAI_API_KEY || '')),
    baseUrl: String(g('BASE_URL', '')).replace(/\/+$/, ''),
    maxTokens: parseInt(g('MAX_TOKENS', '16000'), 10) || 16000,
    think: /^(1|true|on|yes)$/i.test(String(g('THINK', ''))),
    contextLimit: parseInt(g('CONTEXT_LIMIT', '160000'), 10) || 160000,
    mode: g('MODE', 'ask'),
    port: parseInt(g('PORT', '3737'), 10) || 3737,
    host: g('HOST', '127.0.0.1'),
    uiPassword: g('UI_PASSWORD', ''),
    proxy: g('HTTPS_PROXY', ''),
    siteUrl: String(g('SITE_URL', 'https://yasinkhodro.com')).replace(/\/+$/, ''),
    siteUser: g('SITE_USER', ''),
    sitePass: g('SITE_PASS', ''),
    siteRepo: g('SITE_REPO', ''),
    tavilyKey: g('TAVILY_API_KEY', ''),
    workspace: path.resolve(ROOT, g('WORKSPACE', 'workspace')),
    sessionsDir: path.join(ROOT, 'sessions'),
    backupsDir: path.join(ROOT, 'backups'),
    memoryFile: path.join(ROOT, 'memory', 'MEMORY.md'),
    profileFile: path.join(ROOT, 'profiles', g('PROFILE', 'yasin-khodro') + '.md'),
    extraRoots: String(g('EXTRA_ROOTS', '')).split(/[;,]/).map(x => x.trim()).filter(Boolean).map(x => path.resolve(x.replace(/^~(?=$|[\/])/, os.homedir()))),
    platform: `${os.platform()} ${os.release()}`,
  };
  if (!['ask', 'auto-edit', 'auto'].includes(cfg.mode)) cfg.mode = 'ask';
  // LITE = short prompt + fewer tools, for small local models (auto-on for localhost models)
  const lite = String(g('LITE', '')).toLowerCase();
  cfg.lite = lite ? /^(1|true|on|yes)$/.test(lite) : /localhost|127\.0\.0\.1/.test(cfg.baseUrl);
  if (cfg.siteRepo) cfg.siteRepo = path.resolve(ROOT, cfg.siteRepo.replace(/^~(?=$|[\/])/, os.homedir()));
  for (const d of [cfg.workspace, cfg.sessionsDir, cfg.backupsDir, path.dirname(cfg.memoryFile)]) fs.mkdirSync(d, { recursive: true });
  return cfg;
}

// The folders the agent may touch with file tools.
export function allowedRoots(cfg) {
  const r = [cfg.workspace, path.join(ROOT, 'memory'), path.join(ROOT, 'profiles')];
  if (cfg.siteRepo) r.push(cfg.siteRepo);
  r.push(...cfg.extraRoots);
  return r;
}
