// Site source-code tools: build a cumulative update zip the site's admin can install.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { resolvePath, fmtSize } from './files.js';

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// Minimal ZIP writer (deflate), enough for update packages.
export function makeZip(entries) {
  const chunks = []; const central = []; let off = 0;
  const d = new Date(); const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1); const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const { name, data } of entries) {
    const nm = Buffer.from(name, 'utf8'); const crc = crc32(data);
    const comp = /\.(jpe?g|png|webp|mp4|webm|zip|woff2?)$/i.test(name) ? null : zlib.deflateRawSync(data, { level: 9 });
    const body = comp && comp.length < data.length ? comp : data; const method = body === data ? 0 : 8;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(method, 8); h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nm.length, 26); h.writeUInt16LE(0, 28);
    chunks.push(h, nm, body);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10); c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, nm); off += 30 + nm.length + body.length;
  }
  const cd = Buffer.concat(central); const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...chunks, cd, e]);
}

export const projectTools = [
  {
    name: 'build_update_zip',
    risk: 'edit',
    description: 'Make an update zip of the site source (SITE_REPO) with the given repo-relative files/folders, e.g. ["app/lib.php","app/import-v117.json","assets/c117"]. Checks PHP syntax first, refuses data/ and uploads/. Saves to the workspace as yasin-khodro-update-<version>.zip. The owner installs it in the admin panel (or use site_install_update).',
    input_schema: { type: 'object', properties: { version: { type: 'integer' }, files: { type: 'array', items: { type: 'string' } } }, required: ['version', 'files'] },
    async run({ version, files }, ctx) {
      const repo = ctx.cfg.siteRepo; if (!repo) throw new Error('SITE_REPO is not set in .env');
      const entries = []; const bad = [];
      const add = abs => {
        const rel = path.relative(repo, abs).split(path.sep).join('/');
        if (/^(data|uploads|\.git)(\/|$)/.test(rel) || /(^|\/)(\.env|auth\.json|secret\.key)$/.test(rel)) return;
        if (rel.endsWith('.php')) { try { execFileSync('php', ['-l', abs], { stdio: 'pipe' }); } catch (e) { if (e.code !== 'ENOENT') bad.push(rel + ': ' + String(e.stdout || e.message).trim()); } }
        entries.push({ name: rel, data: fs.readFileSync(abs) });
      };
      for (const f of files) {
        const abs = path.resolve(repo, f); if (!abs.startsWith(repo)) throw new Error('outside repo: ' + f);
        if (!fs.existsSync(abs)) throw new Error('not found: ' + f);
        if (fs.statSync(abs).isDirectory()) { const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : add(p); } }; walk(abs); }
        else add(abs);
      }
      if (bad.length) throw new Error('PHP syntax errors — fix first:\n' + bad.join('\n'));
      const out = resolvePath(ctx, `yasin-khodro-update-${version}.zip`);
      const buf = makeZip(entries); fs.writeFileSync(out, buf);
      return `Built ${out} (${entries.length} files, ${fmtSize(buf.length)})\n` + entries.map(e => '  ' + e.name).join('\n');
    },
  },
];
