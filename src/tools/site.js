// Live-site tools for yasinkhodro.com — talk to the site's own api.php exactly like the admin panel does.
import fs from 'node:fs';
import path from 'node:path';
import { resolvePath } from './files.js';

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm' };

export class SiteClient {
  constructor(cfg) { this.cfg = cfg; this.sid = ''; this.q = Promise.resolve(); }
  // one request at a time: kind to shared hosting, and avoids parallel logins
  req(r, o = {}) { const run = this.q.then(() => this._req(r, o)); this.q = run.catch(() => {}); return run; }
  url(r, q = {}) {
    const u = new URL(this.cfg.siteUrl + '/api.php');
    u.searchParams.set('r', r);
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    return u.toString();
  }
  async login() {
    if (!this.cfg.siteUser || !this.cfg.sitePass) throw new Error('SITE_USER / SITE_PASS are not set in .env — ask the owner to fill them in (never ask him to paste the password in chat).');
    const r = await fetch(this.url('login'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-req': '1' }, body: JSON.stringify({ u: this.cfg.siteUser, p: this.cfg.sitePass }) });
    if (r.status === 429) throw new Error('Too many login attempts — the site locked logins for ~10 minutes.');
    if (!r.ok) throw new Error('Site login failed (HTTP ' + r.status + '). Check SITE_USER / SITE_PASS in .env.');
    const sc = r.headers.getSetCookie?.() || [r.headers.get('set-cookie') || ''];
    const m = sc.join(';').match(/sid=([^;]+)/);
    if (!m) throw new Error('Login worked but no session cookie came back.');
    this.sid = m[1];
  }
  async _req(r, { method = 'GET', q, json, raw, type, headers = {}, auth = true, retry = true } = {}) {
    if (auth && !this.sid) await this.login();
    const h = { 'x-req': '1', ...headers };
    if (this.sid) h.cookie = 'sid=' + this.sid;
    let body;
    if (json !== undefined) { body = JSON.stringify(json); h['content-type'] = 'application/json'; }
    else if (raw) { body = raw; h['content-type'] = type || 'application/octet-stream'; }
    const res = await fetch(this.url(r, q), { signal: AbortSignal.timeout(r === 'update' || r === 'upload' ? 600000 : 120000), method: method === 'GET' ? 'GET' : 'POST', headers: method !== 'GET' && method !== 'POST' ? { ...h, 'x-method': method } : h, body });
    if (res.status === 401 && auth && retry) { this.sid = ''; return this._req(r, { method, q, json, raw, type, headers, auth, retry: false }); }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json().catch(() => null) : await res.text();
    if (!res.ok) { const e = new Error(`Site API ${r} → HTTP ${res.status} ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data)}`); e.status = res.status; e.data = data; throw e; }
    return data;
  }
  async data() { return this.req('data'); }
  // read-modify-write with the site's version check; retries on conflict
  async mutate(fn, ctx) {
    for (let a = 0; a < 3; a++) {
      const d = await this.data();
      saveBackup(ctx.cfg, d);
      const result = await fn(d);
      try { const v = await this.req('data', { method: 'PUT', json: d }); return { result, v: v.v }; }
      catch (e) { if (e.status === 409 && a < 2) continue; throw e; }
    }
  }
}

function saveBackup(cfg, d) {
  const dir = cfg.backupsDir; fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `site-data-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(f, JSON.stringify(d));
  const all = fs.readdirSync(dir).filter(x => x.startsWith('site-data-')).sort();
  for (const old of all.slice(0, Math.max(0, all.length - 40))) fs.unlinkSync(path.join(dir, old));
}

export const carUrl = (cfg, c) => `${cfg.siteUrl}/${(String(c.brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'car')}/${c.slug || ''}`;
const carLine = c => `${c.id} | ${c.title || ''} | ${c.brand || ''} ${c.model || ''} ${c.year || ''} | ${c.price ? c.price.toLocaleString('en') + ' ' + (c.cur || 'AED') : 'قیمت: تماس'} | ${c.status || ''} | ${c.km ? c.km + ' km' : 'صفر'} | ${c._url || ''} | ${(c.imgs || []).length} img`;

const site = ctx => (ctx.agent.site ||= new SiteClient(ctx.cfg));

export const siteTools = [
  {
    name: 'site_status',
    risk: 'read',
    description: 'Check the live site: login works, data version, number of cars / blog posts / leads, PHP info.',
    input_schema: { type: 'object', properties: {} },
    async run(_, ctx) {
      const s = site(ctx);
      const chk = await s.req('check'); const d = await s.data();
      let leads = []; try { leads = await s.req('leads'); } catch {}
      const L = Array.isArray(leads) ? leads : (leads.items || leads.leads || []);
      return JSON.stringify({ site: ctx.cfg.siteUrl, api: chk, version: d.v, cars: (d.cars || []).length, brands: (d.brands || []).length, blog: (d.blog || []).length, leads: L.length, newLeads: L.filter(x => x.st === 'new' || !x.st).length, siteName: d.site?.name }, null, 1);
    },
  },
  {
    name: 'site_list_cars',
    risk: 'read',
    description: 'List cars on the live site (id | title | brand model year | price | status | km | url | photos). Filter with q (matches title/brand/model/id), brand, status. Newest first.',
    input_schema: { type: 'object', properties: { q: { type: 'string' }, brand: { type: 'string' }, status: { type: 'string' }, limit: { type: 'integer' } } },
    async run({ q, brand, status, limit = 300 }, ctx) {
      const d = await site(ctx).data(); let cars = d.cars || [];
      if (q) { const k = q.toLowerCase(); cars = cars.filter(c => [c.id, c.title, c.brand, c.model, c.trim, c.slug].join(' ').toLowerCase().includes(k)); }
      if (brand) cars = cars.filter(c => (c.brand || '').toLowerCase() === brand.toLowerCase());
      if (status) cars = cars.filter(c => (c.status || '') === status);
      return `${cars.length} cars${cars.length > limit ? ` (showing ${limit})` : ''}:\n` + cars.slice(0, limit).map(c => carLine({ ...c, _url: carUrl(ctx.cfg, c) })).join('\n');
    },
  },
  {
    name: 'site_get_car',
    risk: 'read',
    description: 'Get the full record of one car by id (all fields).',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    async run({ id }, ctx) {
      const d = await site(ctx).data(); const c = (d.cars || []).find(x => x.id === id);
      if (!c) throw new Error('No car with id ' + id);
      return JSON.stringify(c, null, 1);
    },
  },
  {
    name: 'site_save_car',
    risk: 'site',
    description: 'Add a new car or update an existing one on the LIVE site. Pass `car` with the fields to set; with an existing id only the given fields change (merge). New cars go to the top. Upload photos first with site_upload_image and put the returned URLs in car.imgs. Prices in AED with cur:"AED". Slug is made automatically.',
    input_schema: {
      type: 'object', required: ['car'],
      properties: {
        car: {
          type: 'object', description: 'Car fields: id, title, brand (English, e.g. Toyota), model, trim, year, price, cur, km, color, intColor, body (suv|sedan|pickup|hatchback|coupe|van|heavy…), gear, fuel, engine, cyl, drive, seats, doors, steer, spec, cat, status (موجود|فروخته شد|رزرو), origin, imgs[], desc, fxS, fxT, fxE, fxI',
          properties: { id: { type: 'string' } }, additionalProperties: true,
        },
      },
    },
    async run({ car }, ctx) {
      if (!car || typeof car !== 'object') throw new Error('car object is required');
      const { result, v } = await site(ctx).mutate(d => {
        d.cars ||= [];
        const i = car.id ? d.cars.findIndex(x => x.id === car.id) : -1;
        if (i >= 0) { d.cars[i] = { ...d.cars[i], ...car }; return { updated: car.id }; }
        const c = { cur: 'AED', km: 0, status: 'موجود', src: 'egent', ...car };
        c.id ||= 'eg' + Math.random().toString(36).slice(2, 9);
        c.date ||= new Date().toISOString().slice(0, 10);
        d.cars.unshift(c);
        return { added: c.id };
      }, ctx);
      const d = await site(ctx).data(); const c = d.cars.find(x => x.id === (result.added || result.updated));
      return `${result.added ? 'Added' : 'Updated'} ${c.id} → ${carUrl(ctx.cfg, c)} (site version ${v})`;
    },
  },
  {
    name: 'site_delete_cars',
    risk: 'site',
    description: 'Remove cars from the live site by id (a local backup of the data is kept, so it can be undone with site_restore_backup).',
    input_schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] },
    async run({ ids }, ctx) {
      const { result } = await site(ctx).mutate(d => { const before = d.cars.length; d.cars = d.cars.filter(c => !ids.includes(c.id)); return before - d.cars.length; }, ctx);
      return `Removed ${result} car(s).`;
    },
  },
  {
    name: 'site_upload_image',
    risk: 'site',
    description: 'Upload a local photo/video (jpg/png/webp/mp4/webm) to the site. Returns its URL for car.imgs, blog covers, etc. Clean plates/dealer logos BEFORE uploading.',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async run({ path: p }, ctx) {
      const abs = resolvePath(ctx, p); const ext = path.extname(abs).toLowerCase();
      if (!MIME[ext]) throw new Error('Only jpg/png/webp/mp4/webm');
      const r = await site(ctx).req('upload', { method: 'POST', raw: fs.readFileSync(abs), type: MIME[ext] });
      return r.url;
    },
  },
  {
    name: 'site_blur_image',
    risk: 'site',
    description: 'Blur (or crop) areas of a photo that is ALREADY on the site (an /uploads/ URL), e.g. a licence plate or another dealer\'s sign. rects use 0..1 fractions of width/height. Returns the NEW url — then replace it in the car\'s imgs.',
    input_schema: { type: 'object', properties: { url: { type: 'string' }, rects: { type: 'array', items: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, required: ['x', 'y', 'w', 'h'] } }, mode: { type: 'string', enum: ['blur', 'crop'] } }, required: ['url', 'rects'] },
    async run({ url, rects, mode = 'blur' }, ctx) {
      const r = await site(ctx).req('img-edit', { method: 'POST', json: { url, rects, mode } });
      return `New image: ${r.url} (old: ${r.old})`;
    },
  },
  {
    name: 'site_blog',
    risk: 'site',
    description: 'Blog posts on the site. action "list" → all posts; action "save" → create/update a post {id?, title, slug?, desc, body (markdown), cover?, tags, cars[] (car ids), status: "pub"|"draft"}.',
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'save'] }, post: { type: 'object', additionalProperties: true } }, required: ['action'] },
    readOnly: input => input.action === 'list',
    async run({ action, post }, ctx) {
      const s = site(ctx);
      if (action === 'list') { const r = await s.req('blog-list'); return `auto-publish: ${r.auto ? 'on' : 'off'}\n` + r.posts.map(p => `${p.id} | ${p.date} | ${p.status} | ${p.title} | /blog/${p.slug}`).join('\n'); }
      if (!post?.title || !post?.body) throw new Error('post.title and post.body are required');
      const r = await s.req('blog-save', { method: 'POST', json: { post } });
      return `Saved post ${r.id} (${r.status}) → ${ctx.cfg.siteUrl}/${r.url}`;
    },
  },
  {
    name: 'site_leads',
    risk: 'read',
    description: 'Customer requests (leads) sent from the site form: name, phone, wanted model/budget, status.',
    input_schema: { type: 'object', properties: { limit: { type: 'integer' } } },
    async run({ limit = 50 }, ctx) {
      const r = await site(ctx).req('leads');
      const L = Array.isArray(r) ? r : (r.items || r.leads || []);
      return JSON.stringify(L.slice(0, limit), null, 1);
    },
  },
  {
    name: 'site_settings',
    risk: 'site',
    description: 'Read (action "get") or change (action "set" with patch) the site settings object `site` (name, phone, texts, SEO fields, banners…). "set" merges the patch.',
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: ['get', 'set'] }, patch: { type: 'object', additionalProperties: true } }, required: ['action'] },
    readOnly: input => input.action === 'get',
    async run({ action, patch }, ctx) {
      const s = site(ctx);
      if (action === 'get') { const d = await s.data(); return JSON.stringify(d.site, null, 1).slice(0, 60000); }
      await s.mutate(d => { d.site = { ...d.site, ...patch }; }, ctx);
      return 'Settings updated: ' + Object.keys(patch || {}).join(', ');
    },
  },
  {
    name: 'site_data_query',
    risk: 'read',
    description: 'Run a read-only JavaScript expression over the full site data `d` (keys: site, cars, brands, cats, blog, sliders…) and get the JSON result. Example: d.cars.filter(c=>c.brand==="Toyota").map(c=>[c.id,c.price])',
    input_schema: { type: 'object', properties: { expr: { type: 'string' } }, required: ['expr'] },
    async run({ expr }, ctx) {
      const d = await site(ctx).data();
      const fn = new Function('d', `"use strict"; return (${expr});`);
      const out = JSON.stringify(fn(structuredClone(d)), null, 1) ?? 'undefined';
      return out.length > 80000 ? out.slice(0, 80000) + '\n…[cut]' : out;
    },
  },
  {
    name: 'site_backup',
    risk: 'read',
    description: 'Download the full site data (data.json) into backups/ on this computer, and list the local backups.',
    input_schema: { type: 'object', properties: {} },
    async run(_, ctx) {
      const d = await site(ctx).data(); saveBackup(ctx.cfg, d);
      return fs.readdirSync(ctx.cfg.backupsDir).filter(x => x.startsWith('site-data-')).sort().reverse().slice(0, 15).join('\n');
    },
  },
  {
    name: 'site_restore_backup',
    risk: 'site',
    description: 'Put a local backup (from backups/, made automatically before every live change) back on the site — the undo button. Use the file name from site_backup.',
    input_schema: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] },
    async run({ file }, ctx) {
      const f = path.join(ctx.cfg.backupsDir, path.basename(file));
      const old = JSON.parse(fs.readFileSync(f, 'utf8'));
      await site(ctx).mutate(d => { for (const k of Object.keys(d)) if (k !== 'v') delete d[k]; Object.assign(d, old, { v: d.v }); }, ctx);
      return 'Restored ' + path.basename(f);
    },
  },
  {
    name: 'site_install_update',
    risk: 'site',
    description: 'Install a code update zip (made with build_update_zip) on the live site through the admin "update" feature. The site keeps its own undo for updates.',
    input_schema: { type: 'object', properties: { zip_path: { type: 'string' } }, required: ['zip_path'] },
    async run({ zip_path }, ctx) {
      const abs = resolvePath(ctx, zip_path);
      const r = await site(ctx).req('update', { method: 'POST', raw: fs.readFileSync(abs), type: 'application/zip' });
      return 'Installed: ' + JSON.stringify(r).slice(0, 2000);
    },
  },
];
