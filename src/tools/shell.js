// Run shell commands on the owner's computer (bash on Mac/Linux, PowerShell on Windows).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { resolvePath } from './files.js';

const WIN = process.platform === 'win32';

export const shellTools = [
  {
    name: 'run_command',
    risk: 'exec',
    description: `Run a shell command on this computer (${WIN ? 'PowerShell' : 'bash'}) and get stdout+stderr. Use it for php -l, git, ffmpeg, python, node, zip, image tools, etc. Default timeout 120s (max 600s). cwd defaults to the workspace. Never print secrets from .env.`,
    input_schema: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string' }, timeout_ms: { type: 'integer' } }, required: ['command'] },
    async run({ command, cwd, timeout_ms = 120000 }, ctx) {
      const dir = cwd ? resolvePath(ctx, cwd) : ctx.cfg.workspace;
      if (!fs.existsSync(dir)) throw new Error('cwd does not exist: ' + dir);
      const [sh, args] = WIN ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]] : ['bash', ['-lc', command]];
      return await new Promise(resolve => {
        const env = { ...process.env };
        for (const k of ['API_KEY', 'SITE_PASS', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'TAVILY_API_KEY', 'UI_PASSWORD']) delete env[k];
        const p = spawn(sh, args, { cwd: dir, env, windowsHide: true });
        let out = ''; const add = d => { out += d.toString(); if (out.length > 400000) out = out.slice(0, 200000) + '\n…[cut]…\n' + out.slice(-150000); ctx.emit?.({ type: 'tool_progress', text: d.toString() }); };
        p.stdout.on('data', add); p.stderr.on('data', add);
        const t = setTimeout(() => { p.kill('SIGKILL'); out += `\n[stopped after ${Math.min(timeout_ms, 600000) / 1000}s]`; }, Math.min(timeout_ms, 600000));
        const onAbort = () => p.kill('SIGKILL'); ctx.signal?.addEventListener('abort', onAbort, { once: true });
        p.on('close', code => { clearTimeout(t); ctx.signal?.removeEventListener('abort', onAbort); resolve((out.trim() || '(no output)') + (code ? `\n[exit code ${code}]` : '')); });
        p.on('error', e => { clearTimeout(t); resolve('Failed to start: ' + e.message); });
      });
    },
  },
];
