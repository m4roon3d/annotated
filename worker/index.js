// annotated page reader: a small Cloudflare Worker that fetches a web page and returns its readable text as JSON.
// GET /fetch?url=https://example.com/post  ->  { url, title, site, author, date, text, truncated }
// GET /health                               ->  { ok: true, protected: <true when ACCESS_TOKEN is set> }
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
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || 'https://m4roon3d.github.io').split(',').map((s) => s.trim()).filter(Boolean);
    const originOk = !origin || allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    const cors = origin && originOk ? {
      'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
      'Access-Control-Allow-Headers': 'x-annotated-token', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '86400',
    } : {};
    const reply = (status, body) => new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': status === 200 ? 'private, max-age=300' : 'no-store', ...cors },
    });
    if (!originOk) return reply(403, { error: 'This site is not allowed to use the reader.' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return reply(405, { error: 'Use GET.' });

    const u = new URL(request.url);
    if (u.pathname === '/health') return reply(200, { ok: true, protected: !!env.ACCESS_TOKEN });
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
