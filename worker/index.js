// annotated page reader: a small Cloudflare Worker that fetches a web page and returns its readable text as JSON.
// GET /fetch?url=https://example.com/post  ->  { url, title, site, author, date, text, truncated }
// GET /health                               ->  { ok: true, protected: <true when ACCESS_TOKEN is set> }
// Sync (needs a D1 database bound as DB): POST /sync/push, GET /sync/pull?since=, POST /sync/pair-check. Header x-annotated-sync carries the sync key.
// Curator (needs DB and the GEMINI_API_KEY secret): runs daily on a cron trigger, POST /curator/run runs it now.
// Settings (Worker variables): ALLOWED_ORIGINS (comma separated, default the GitHub Pages site), ACCESS_TOKEN (optional secret).
// ALLOW_PRIVATE=1 is for local testing only: it switches off the private-address checks.

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_TEXT = 400000;
const TIMEOUT_MS = 12000;
const MAX_REDIRECTS = 4;
const UA = 'Mozilla/5.0 (compatible; annotated-reader/1.0; +https://m4roon3d.github.io/annotated/)';
const SKIP_STRICT = 'script,style,noscript,svg,canvas,template,iframe,nav,footer,form,aside,header,button,select,dialog';
const SKIP_LOOSE = 'script,style,noscript,svg,canvas,template,iframe';
const BR = '\u0003'; // paragraph break marker; \u0001 and \u0002 stand for newlines and spaces inside <pre>

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(runCurator(env).catch(() => {})); },
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || 'https://m4roon3d.github.io').split(',').map((s) => s.trim()).filter(Boolean);
    const originOk = !origin || allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    const cors = origin && originOk ? {
      'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
      'Access-Control-Allow-Headers': 'x-annotated-token, x-annotated-sync, content-type', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400',
    } : {};
    const reply = (status, body) => new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': status === 200 ? 'private, max-age=300' : 'no-store', ...cors },
    });
    if (!originOk) return reply(403, { error: 'This site is not allowed to use the reader.' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const u = new URL(request.url);
    if (u.pathname.startsWith('/sync/') || u.pathname.startsWith('/curator/')) return handleSync(request, env, u, reply);
    if (request.method !== 'GET') return reply(405, { error: 'Use GET.' });

    if (u.pathname === '/health') return reply(200, { ok: true, protected: !!env.ACCESS_TOKEN, sync: !!env.DB, curator: !!(env.DB && env.GEMINI_API_KEY) });
    if (u.pathname !== '/fetch') return reply(404, { error: 'Not found.' });
    if (env.ACCESS_TOKEN && request.headers.get('x-annotated-token') !== env.ACCESS_TOKEN) return reply(401, { error: 'The access token is missing or wrong.' });

    let target;
    try { target = new URL(u.searchParams.get('url') || ''); } catch { return reply(400, { error: "That isn't a web address." }); }
    const priv = env.ALLOW_PRIVATE === '1';
    const bad = priv ? '' : blocked(target);
    if (bad) return reply(400, { error: bad });

    try {
      const { res, url } = await load(target, priv);
      if (!res.ok) return reply(502, { error: `The site answered ${res.status}.`, status: res.status });
      const type = (res.headers.get('content-type') || '').toLowerCase();
      if (type.includes('application/pdf') || /\.pdf$/i.test(url.pathname)) return reply(415, { error: 'That link is a PDF. Download it and use Upload a file instead.' });
      const html = !type || /html|xml/.test(type);
      if (!html && !type.startsWith('text/')) return reply(415, { error: `Can't read ${type.split(';')[0]}.` });
      const { bytes, truncated } = await readCapped(res, MAX_BYTES);

      let page;
      if (html) {
        page = await extractHtml(bytes, type, SKIP_STRICT, 'body');
        if (page.text.length < 300) { const loose = await extractHtml(bytes, type, SKIP_LOOSE, 'body'); if (loose.text.length > page.text.length) page = loose; }
        if (page.text.length < 300) { const any = await extractHtml(bytes, type, SKIP_LOOSE, 'html'); if (any.text.length > page.text.length) page = any; }
      } else {
        page = { title: '', site: '', author: '', date: '', text: tidy(decode(bytes, type)) };
      }
      if (page.text.replace(/\s/g, '').length < 120) return reply(422, { error: "Couldn't find readable text on that page. It may need JavaScript or a login. Paste the text instead." });
      let text = page.text, cut = truncated;
      if (text.length > MAX_TEXT) { text = text.slice(0, MAX_TEXT); cut = true; }
      return reply(200, { url: url.href, title: page.title, site: page.site || url.hostname.replace(/^www\./, ''), author: page.author, date: page.date, text, truncated: cut });
    } catch (e) {
      if (e instanceof HttpError) return reply(e.status, { error: e.message });
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return reply(504, { error: 'The site took too long to answer.' });
      return reply(502, { error: "Couldn't reach that site." });
    }
  },
};

function blocked(t) {
  if (!/^https?:$/.test(t.protocol)) return 'Only http and https links work.';
  if (t.username || t.password) return 'Links with a login in them are not allowed.';
  if (t.port && !['80', '443'].includes(t.port)) return 'Only the standard web ports work.';
  const h = t.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || (!h.includes('.') && !h.includes(':'))) return 'That address is private.';
  if (h.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return "Use the page's web address, not an IP address.";
  return '';
}

async function load(start, priv) {
  let url = start;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const res = await fetch(url.href, {
      redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), cf: { cacheTtl: 300 },
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'accept-language': 'en' },
    });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) return { res, url };
    url = new URL(next, url);
    const bad = priv ? '' : blocked(url);
    if (bad) throw new HttpError(400, bad);
  }
  throw new HttpError(502, 'Too many redirects.');
}

async function readCapped(res, max) {
  const reader = res.body.getReader(), chunks = [];
  let n = 0, truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length;
    if (n >= max) { truncated = true; await reader.cancel(); break; }
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return { bytes: truncated ? out.slice(0, max) : out, truncated };
}

function decode(bytes, type) {
  const cs = (/charset=([\w-]+)/i.exec(type || '') || [])[1] || 'utf-8';
  try { return new TextDecoder(cs).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', trade: '™', laquo: '«', raquo: '»', bull: '•', middot: '·' };
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m; } catch { return m; } }
    return ENT[e.toLowerCase()] ?? m;
  });
}

// Plain text: keep paragraphs and line breaks.
function tidy(text) {
  return String(text).replace(/\r\n?/g, '\n').split(/\n\s*\n+/).map((p) => p.trim()).filter((p) => p.length > 2).join('\n\n');
}

function finish(parts) {
  const s = decodeEntities(parts.join('')).replace(/\s+/g, ' ');
  const paras = s.split(/\u0003+/).map((p) => p.trim()).filter((p, i, a) => p.length > 2 && p !== a[i - 1]);
  return paras.join('\n\n').replace(/\u0001/g, '\n').replace(/\u0002/g, ' ');
}

function normDate(d) {
  const t = Date.parse(String(d || '').trim());
  if (!Number.isFinite(t)) return '';
  const y = new Date(t).getUTCFullYear();
  return y >= 1990 && t < Date.now() + 864e5 ? new Date(t).toISOString().slice(0, 10) : '';
}

async function extractHtml(bytes, type, skipSel, textSel) {
  const bufs = { article: [], main: [], body: [] };
  const depth = { skip: 0, article: 0, main: 0, pre: 0 };
  const m = { title: '', ogTitle: '', h1: '', h1done: false, site: '', author: '', date: '', time: '', ld: '' };
  const push = (s) => { bufs.body.push(s); if (depth.article) bufs.article.push(s); if (depth.main) bufs.main.push(s); };
  const track = (name) => ({ element(el) { if (el.selfClosing) return; depth[name]++; el.onEndTag(() => { depth[name]--; }); } });

  const rw = new HTMLRewriter()
    .on(skipSel, track('skip'))
    .on('article', track('article'))
    .on('main', track('main'))
    .on('pre', { element(el) { depth.pre++; push(BR); el.onEndTag(() => { depth.pre--; push(BR); }); } })
    .on('p,li,h1,h2,h3,h4,h5,h6,blockquote,tr,div,section,figcaption,dt,dd,table,ul,ol,br', { element(el) { push(BR); if (!el.selfClosing) el.onEndTag(() => push(BR)); } })
    .on(textSel, { text(t) { if (depth.skip) return; push(depth.pre ? t.text.replace(/\n/g, '\u0001').replace(/ /g, '\u0002') : t.text); } })
    .on('title', { text(t) { m.title += t.text; } })
    .on('h1', { text(t) { if (!m.h1done) m.h1 += t.text; }, element(el) { if (!el.selfClosing) el.onEndTag(() => { if (m.h1.trim()) m.h1done = true; }); } })
    .on('time[datetime]', { element(el) { m.time ||= el.getAttribute('datetime') || ''; } })
    .on('script[type="application/ld+json"]', { text(t) { if (m.ld.length < 100000) m.ld += t.text; } })
    .on('meta', { element(el) {
      const k = (el.getAttribute('property') || el.getAttribute('name') || el.getAttribute('itemprop') || '').toLowerCase();
      const c = el.getAttribute('content') || '';
      if (!c) return;
      if (k === 'og:title' || k === 'twitter:title') m.ogTitle ||= c;
      else if (k === 'og:site_name') m.site ||= c;
      else if ((k === 'author' || k === 'article:author') && !/^https?:/i.test(c)) m.author ||= c;
      else if (['article:published_time', 'og:published_time', 'date', 'datepublished', 'dc.date', 'dc.date.issued', 'publish-date', 'parsely-pub-date', 'sailthru.date'].includes(k)) m.date ||= c;
    } });

  await rw.transform(new Response(bytes, { headers: { 'content-type': type || 'text/html; charset=utf-8' } })).arrayBuffer();

  const article = finish(bufs.article), main = finish(bufs.main), body = finish(bufs.body);
  const text = article.length >= 400 ? article : main.length >= 400 ? main : body;
  const ldDate = (/"datePublished"\s*:\s*"([^"]+)"/.exec(m.ld) || [])[1] || '';
  const ldHead = (/"headline"\s*:\s*"([^"]{4,200})"/.exec(m.ld) || [])[1] || '';
  const h1 = decodeEntities(m.h1).replace(/\s+/g, ' ').trim();
  const pick = [h1.length >= 6 && h1.length <= 200 ? h1 : '', decodeEntities(ldHead), decodeEntities(m.ogTitle), decodeEntities(m.title)].map((x) => x.replace(/\s+/g, ' ').trim()).find(Boolean) || '';
  return {
    title: pick.slice(0, 200), site: decodeEntities(m.site).trim().slice(0, 80), author: decodeEntities(m.author).trim().slice(0, 80),
    date: normDate(m.date) || normDate(ldDate) || normDate(m.time), text,
  };
}

/* ============================== Sync ============================== */
// The library lives in D1 as small records: key, JSON value, the client's edit time (`at`), a delete flag, and the server time of the last write (`upd`).
// The newest edit per record wins. Values over CHUNK characters are stored in several rows (`part`), with the metadata on part 0.
// The sync key is the secret: only its SHA-256 is used as the owner id, so the key itself is never stored.
const CHUNK = 600000, PUSH_MAX = 90, PULL_MAX = 150;
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS rec (sid TEXT NOT NULL, k TEXT NOT NULL, part INTEGER NOT NULL, v TEXT NOT NULL, at INTEGER NOT NULL, del INTEGER NOT NULL DEFAULT 0, upd INTEGER NOT NULL, parts INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (sid, k, part))'),
    db.prepare('CREATE INDEX IF NOT EXISTS rec_upd ON rec (sid, part, upd)'),
  ]);
  schemaReady = true;
}
async function ownerOf(request, env) {
  const key = request.headers.get('x-annotated-sync') || '';
  if (key.length < 24 || key.length > 200) return null;
  return sha256('annotated-sync:' + key);
}
async function handleSync(request, env, u, reply) {
  if (!env.DB) return reply(501, { error: 'Sync is not set up on this Worker yet. Add a D1 database named DB (see worker/README.md).' });
  const sid = await ownerOf(request, env);
  if (!sid) return reply(401, { error: 'The sync key is missing or too short.' });
  await ensureSchema(env.DB);
  const db = env.DB;
  try {
    if (u.pathname === '/sync/status' && request.method === 'GET') {
      const r = await db.prepare('SELECT COUNT(*) AS n, MAX(upd) AS last FROM rec WHERE sid = ? AND part = 0 AND del = 0').bind(sid).first();
      return reply(200, { ok: true, records: r?.n || 0, last: r?.last || 0, curator: !!env.GEMINI_API_KEY });
    }
    if (u.pathname === '/sync/pull' && request.method === 'GET') {
      const since = Math.max(0, Number(u.searchParams.get('since')) || 0);
      const { results } = await db.prepare('SELECT k, v, at, del, upd, parts FROM rec WHERE sid = ? AND part = 0 AND upd >= ? ORDER BY upd, k LIMIT ?').bind(sid, since, PULL_MAX).all();
      const rows = results || [], multi = rows.filter((r) => r.parts > 1);
      const extra = new Map();
      for (let i = 0; i < multi.length; i += 40) {
        const ks = multi.slice(i, i + 40);
        const { results: more } = await db.prepare(`SELECT k, part, v FROM rec WHERE sid = ? AND part > 0 AND k IN (${ks.map(() => '?').join(',')}) ORDER BY k, part`).bind(sid, ...ks.map((r) => r.k)).all();
        for (const m of more || []) { if (!extra.has(m.k)) extra.set(m.k, []); extra.get(m.k)[m.part - 1] = m.v; }
      }
      const records = rows.map((r) => ({ k: r.k, at: r.at, del: !!r.del, upd: r.upd, v: r.parts > 1 ? r.v + (extra.get(r.k) || []).join('') : r.v }));
      return reply(200, { records, more: rows.length === PULL_MAX, now: Date.now() });
    }
    if (u.pathname === '/sync/push' && request.method === 'POST') {
      const body = await request.json().catch(() => null);
      const recs = Array.isArray(body?.records) ? body.records.slice(0, PUSH_MAX) : null;
      if (!recs) return reply(400, { error: 'Send {records: [...]}.' });
      const clean = recs.filter((r) => typeof r?.k === 'string' && r.k.length < 200 && Number.isFinite(r.at) && typeof (r.v ?? '') === 'string');
      const have = new Map();
      for (let i = 0; i < clean.length; i += 80) {
        const ks = clean.slice(i, i + 80).map((r) => r.k);
        const { results } = await db.prepare(`SELECT k, at FROM rec WHERE sid = ? AND part = 0 AND k IN (${ks.map(() => '?').join(',')})`).bind(sid, ...ks).all();
        for (const r of results || []) have.set(r.k, r.at);
      }
      const now = Date.now(), stmts = [], accepted = [], stale = [];
      for (const r of clean) {
        if ((have.get(r.k) ?? -1) > r.at) { stale.push(r.k); continue; }
        const v = r.del ? '' : r.v || '', n = Math.max(1, Math.ceil(v.length / CHUNK));
        stmts.push(db.prepare('DELETE FROM rec WHERE sid = ? AND k = ?').bind(sid, r.k));
        for (let p = 0; p < n; p++) stmts.push(db.prepare('INSERT INTO rec (sid, k, part, v, at, del, upd, parts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(sid, r.k, p, v.slice(p * CHUNK, (p + 1) * CHUNK), r.at, r.del ? 1 : 0, now, n));
        accepted.push(r.k);
      }
      for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
      return reply(200, { accepted, stale, now });
    }
    if (u.pathname === '/sync/forget' && request.method === 'POST') {
      await db.prepare('DELETE FROM rec WHERE sid = ?').bind(sid).run();
      return reply(200, { ok: true });
    }
    if (u.pathname === '/curator/run' && request.method === 'POST') {
      if (!env.GEMINI_API_KEY) return reply(501, { error: 'Add a GEMINI_API_KEY secret to the Worker first.' });
      const out = await runCurator(env, sid);
      return reply(200, out);
    }
  } catch (e) { return reply(500, { error: `Sync failed: ${String(e.message || e).slice(0, 200)}` }); }
  return reply(404, { error: 'Not found.' });
}
// Read one whole record (all parts) as parsed JSON, or null.
async function readRec(db, sid, k) {
  const { results } = await db.prepare('SELECT part, v, at, del FROM rec WHERE sid = ? AND k = ? ORDER BY part').bind(sid, k).all();
  if (!results?.length || results[0].del) return null;
  try { return { at: results[0].at, value: JSON.parse(results.map((r) => r.v).join('')) }; } catch { return null; }
}
async function writeRec(db, sid, k, value, at) {
  const v = JSON.stringify(value), n = Math.max(1, Math.ceil(v.length / CHUNK)), now = Date.now();
  const stmts = [db.prepare('DELETE FROM rec WHERE sid = ? AND k = ?').bind(sid, k)];
  for (let p = 0; p < n; p++) stmts.push(db.prepare('INSERT INTO rec (sid, k, part, v, at, del, upd, parts) VALUES (?, ?, ?, ?, ?, 0, ?, ?)').bind(sid, k, p, v.slice(p * CHUNK, (p + 1) * CHUNK), at, now, n));
  await db.batch(stmts);
}

/* ============================== Curator ============================== */
// Once a day: for each person who turned it on, look for a few new, good sources on their topics, check the links, and leave them in an inbox record.
// Nothing is analyzed here. The app shows the inbox and the person decides.
const CURATOR_MAX_TOPICS = 3, CURATOR_INBOX_CAP = 30;
async function runCurator(env, onlySid = null) {
  if (!env.DB || !env.GEMINI_API_KEY) return { skipped: 'not set up' };
  await ensureSchema(env.DB);
  const q = onlySid ? env.DB.prepare("SELECT DISTINCT sid FROM rec WHERE sid = ? AND k = 'curator' AND part = 0 AND del = 0").bind(onlySid) : env.DB.prepare("SELECT DISTINCT sid FROM rec WHERE k = 'curator' AND part = 0 AND del = 0");
  const { results } = await q.all();
  const out = { people: 0, added: 0 };
  for (const { sid } of results || []) {
    const cfg = (await readRec(env.DB, sid, 'curator'))?.value;
    if (!cfg?.enabled || !Array.isArray(cfg.topics) || !cfg.topics.length) continue;
    out.people++;
    const idx = (await readRec(env.DB, sid, 'libindex'))?.value || [];
    const inbox = (await readRec(env.DB, sid, 'inbox'))?.value || { items: [], seen: [] };
    const seen = new Set([...(inbox.seen || []), ...(inbox.items || []).map((i) => i.url), ...idx.map((i) => i.url).filter(Boolean)]);
    const have = idx.map((i) => i.title).slice(-60);
    const fresh = [];
    for (const topic of cfg.topics.slice(0, CURATOR_MAX_TOPICS)) {
      try { fresh.push(...(await curateTopic(env, String(topic.name || '').slice(0, 120), String(topic.note || '').slice(0, 300), have, seen, cfg.model))); } catch {}
    }
    if (!fresh.length) { await writeRec(env.DB, sid, 'inbox', { ...inbox, ranAt: Date.now() }, Date.now()); continue; }
    const items = [...fresh.map((f) => ({ ...f, id: crypto.randomUUID().slice(0, 8), found: Date.now() })), ...(inbox.items || [])].slice(0, CURATOR_INBOX_CAP);
    await writeRec(env.DB, sid, 'inbox', { items, seen: [...seen].slice(-400), ranAt: Date.now() }, Date.now());
    out.added += fresh.length;
  }
  return out;
}
async function curateTopic(env, topic, note, have, seen, model) {
  if (!topic) return [];
  const prompt = `Find up to 3 NEW, high-quality learning sources about: ${topic}${note ? ` (${note})` : ''}. Prefer a current YouTube tutorial or talk, and well-regarded documentation or articles from the last year. Skip beginner fluff and anything the person already has: ${have.join('; ') || 'nothing yet'}.
Reply with only JSON: [{"title":"...","url":"https://...","why":"one sentence","kind":"video|article"}]. Use full YouTube watch links. Only include addresses you saw in search results.`;
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model || env.GEMINI_MODEL || 'gemini-3.8-flash')}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.2 } }),
  });
  const data = await res.json().catch(() => ({}));
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  let list = [];
  try { list = JSON.parse(text.match(/\[[\s\S]*\]/)?.[0] || '[]'); } catch {}
  const good = [];
  for (const it of list.slice(0, 4)) {
    let url; try { url = new URL(String(it.url)); } catch { continue; }
    if (!/^https?:$/.test(url.protocol)) continue;
    const yt = /(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})/.exec(url.href)?.[1];
    const link = yt ? `https://www.youtube.com/watch?v=${yt}` : url.href;
    if (seen.has(link)) continue;
    try {
      if (yt) {
        const o = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(link)}`);
        if (!o.ok) continue; const j = await o.json();
        good.push({ kind: 'video', url: link, id: yt, title: String(j.title || it.title).slice(0, 200), channel: String(j.author_name || '').slice(0, 100), why: String(it.why || '').slice(0, 300), topic });
      } else {
        const bad = blocked(url); if (bad) continue;
        const { res: pr } = await load(url, false); if (!pr.ok) continue;
        good.push({ kind: 'article', url: link, title: String(it.title || url.hostname).slice(0, 200), channel: url.hostname, why: String(it.why || '').slice(0, 300), topic });
      }
      seen.add(link);
    } catch {}
  }
  return good;
}
