// File tools: read (text, images, PDFs), write, exact-string edit, list, glob, grep.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { allowedRoots } from '../config.js';

const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'vendor', '__pycache__', '.cache']);

export function resolvePath(ctx, p) {
  if (!p || typeof p !== 'string') throw new Error('path is required');
  const home = process.env.HOME || process.env.USERPROFILE || '';
  p = p.replace(/^~(?=$|[\\/])/, home);
  const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(ctx.cfg.workspace, p);
  const roots = allowedRoots(ctx.cfg);
  const ok = roots.some(r => abs === r || abs.startsWith(r + path.sep));
  if (!ok) throw new Error(`Path is outside the allowed folders: ${abs}\nAllowed: ${roots.join(' | ')}\n(The owner can add folders with EXTRA_ROOTS in .env.)`);
  return abs;
}

function walk(dir, cb, depth = 0, max = 12) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < max) { if (cb(p, true) !== false) walk(p, cb, depth + 1, max); } }
    else if (cb(p, false) === 'stop') return 'stop';
  }
}

export function globToRegex(g) {
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') { if (g[i + 1] === '*') { r += '.*'; i++; if (g[i + 1] === '/') i++; } else r += '[^/]*'; }
    else if (c === '?') r += '[^/]';
    else if (c === '{') { const j = g.indexOf('}', i); r += '(' + g.slice(i + 1, j).split(',').map(s => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|') + ')'; i = j; }
    else r += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + r + '$');
}

const isBinary = buf => { const n = Math.min(buf.length, 8000); for (let i = 0; i < n; i++) if (buf[i] === 0) return true; return false; };

export const fileTools = [
  {
    name: 'read_file',
    risk: 'read',
    description: 'Read a file. Text comes back with line numbers (use offset/limit for big files). Images (png/jpg/webp/gif) come back as pictures you can SEE. PDFs come back as the document itself (Claude) or as extracted text. Relative paths are inside the workspace folder.',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer', description: 'first line (1-based)' }, limit: { type: 'integer', description: 'number of lines, default 2000' } }, required: ['path'] },
    async run({ path: p, offset = 1, limit = 2000 }, ctx) {
      const abs = resolvePath(ctx, p);
      const st = fs.statSync(abs);
      if (st.isDirectory()) throw new Error('That is a folder — use list_dir.');
      const ext = path.extname(abs).toLowerCase();
      if (IMG[ext]) {
        if (st.size > 4.5e6) throw new Error('Image is larger than 4.5MB; resize it first (e.g. with run_command + ffmpeg/sips).');
        return [{ type: 'text', text: `Image ${path.basename(abs)} (${Math.round(st.size / 1024)} KB):` }, { type: 'image', media_type: IMG[ext], data: fs.readFileSync(abs).toString('base64') }];
      }
      if (ext === '.pdf') {
        if (ctx.provider.supportsPdf && st.size < 3.2e7) return [{ type: 'text', text: `PDF ${path.basename(abs)}:` }, { type: 'pdf', data: fs.readFileSync(abs).toString('base64') }];
        try { return execFileSync('pdftotext', ['-layout', abs, '-'], { maxBuffer: 5e7 }).toString().slice(0, 200000); }
        catch { throw new Error('Cannot read PDF text here (install poppler "pdftotext", or use a Claude model).'); }
      }
      const buf = fs.readFileSync(abs);
      if (isBinary(buf)) return `Binary file (${st.size} bytes). Use run_command with a suitable program to inspect it.`;
      const lines = buf.toString('utf8').split('\n');
      const from = Math.max(1, offset), to = Math.min(lines.length, from + limit - 1);
      let out = '';
      for (let i = from; i <= to; i++) { const l = lines[i - 1]; out += `${String(i).padStart(6)}\t${l.length > 3000 ? l.slice(0, 3000) + ' …[line cut]' : l}\n`; }
      if (to < lines.length) out += `\n[${lines.length - to} more lines — read again with offset=${to + 1}]`;
      return out || '(empty file)';
    },
  },
  {
    name: 'write_file',
    risk: 'edit',
    description: 'Create or fully overwrite a file with the given content (creates folders). For small changes to an existing file prefer edit_file.',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    async run({ path: p, content }, ctx) {
      const abs = resolvePath(ctx, p);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const existed = fs.existsSync(abs);
      if (existed) ctx.snapshot?.(abs);
      fs.writeFileSync(abs, content ?? '');
      return `${existed ? 'Overwrote' : 'Created'} ${abs} (${Buffer.byteLength(content ?? '')} bytes)`;
    },
  },
  {
    name: 'edit_file',
    risk: 'edit',
    description: 'Replace an exact piece of text in a file. old_string must match exactly (including spaces/indentation) and be unique unless replace_all is true. Read the file first.',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_string', 'new_string'] },
    async run({ path: p, old_string, new_string, replace_all }, ctx) {
      const abs = resolvePath(ctx, p);
      const src = fs.readFileSync(abs, 'utf8');
      if (old_string === new_string) throw new Error('old_string and new_string are the same');
      const n = old_string ? src.split(old_string).length - 1 : 0;
      if (n === 0) throw new Error('old_string was not found in the file. Read the file again and copy the text exactly.');
      if (n > 1 && !replace_all) throw new Error(`old_string appears ${n} times — add more surrounding text to make it unique, or set replace_all.`);
      ctx.snapshot?.(abs);
      const out = replace_all ? src.split(old_string).join(new_string) : src.replace(old_string, () => new_string);
      fs.writeFileSync(abs, out);
      return `Edited ${abs} (${replace_all ? n : 1} replacement${n > 1 && replace_all ? 's' : ''})`;
    },
  },
  {
    name: 'list_dir',
    risk: 'read',
    description: 'List a folder (sizes included). recursive=true shows the tree (max 400 entries).',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, recursive: { type: 'boolean' } }, required: [] },
    async run({ path: p = '.', recursive }, ctx) {
      const abs = resolvePath(ctx, p);
      const out = [];
      if (!recursive) {
        for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
          let s = ''; try { if (e.isFile()) s = ` (${fmtSize(fs.statSync(path.join(abs, e.name)).size)})`; } catch {}
          out.push(e.isDirectory() ? e.name + '/' : e.name + s);
        }
      } else walk(abs, (f, dir) => { out.push(path.relative(abs, f) + (dir ? '/' : '')); return out.length > 400 ? 'stop' : undefined; });
      return `${abs}\n` + (out.sort().join('\n') || '(empty)');
    },
  },
  {
    name: 'glob',
    risk: 'read',
    description: 'Find files by pattern, e.g. "**/*.php" or "assets/c11*/**". Newest first.',
    input_schema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] },
    async run({ pattern, path: p = '.' }, ctx) {
      const abs = resolvePath(ctx, p); const re = globToRegex(pattern); const hits = [];
      walk(abs, (f, dir) => { if (!dir) { const rel = path.relative(abs, f).split(path.sep).join('/'); if (re.test(rel) || re.test(path.basename(f))) hits.push(f); } return hits.length > 2000 ? 'stop' : undefined; });
      hits.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      return hits.slice(0, 300).join('\n') + (hits.length > 300 ? `\n… ${hits.length - 300} more` : '') || 'No files found';
    },
  },
  {
    name: 'grep',
    risk: 'read',
    description: 'Search file contents with a regular expression. Returns file:line: text. Use glob to filter files (e.g. "*.php").',
    input_schema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' }, glob: { type: 'string' }, ignore_case: { type: 'boolean' }, max: { type: 'integer' } }, required: ['pattern'] },
    async run({ pattern, path: p = '.', glob, ignore_case, max = 200 }, ctx) {
      const abs = resolvePath(ctx, p); const re = new RegExp(pattern, ignore_case ? 'i' : ''); const g = glob ? globToRegex(glob) : null; const out = [];
      const check = f => {
        if (g && !g.test(path.basename(f)) && !g.test(path.relative(abs, f).split(path.sep).join('/'))) return;
        let st; try { st = fs.statSync(f); } catch { return; }
        if (st.size > 5e6) return;
        const buf = fs.readFileSync(f); if (isBinary(buf)) return;
        buf.toString('utf8').split('\n').forEach((l, i) => { if (out.length < max && re.test(l)) out.push(`${f}:${i + 1}: ${l.length > 300 ? l.slice(0, 300) + '…' : l}`); });
      };
      if (fs.statSync(abs).isFile()) check(abs); else walk(abs, (f, dir) => { if (!dir) check(f); return out.length >= max ? 'stop' : undefined; });
      return out.join('\n') || 'No matches';
    },
  },
];

export function fmtSize(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
