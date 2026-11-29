// Background worker: starts and stops tab recording (done in a hidden offscreen page) and hands finished recordings to the app.
importScripts('recdb.js');

const APP_BASE = 'https://m4roon3d.github.io/annotated/'; // Keep in sync with content.js, popup.js and the bridge match in manifest.json.
const OWN = chrome.runtime.getURL('');

async function hasOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return ctx.length > 0;
}
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Record the sound of the tab you chose.' });
}
async function closeOffscreen() { if (await hasOffscreen()) await chrome.offscreen.closeDocument(); }
const getState = async () => (await chrome.storage.local.get('rec')).rec || null;
const setState = (rec) => (rec ? chrome.storage.local.set({ rec }) : chrome.storage.local.remove('rec'));

function toBase64(buf) {
  const bytes = new Uint8Array(buf), STEP = 0x8000;
  let s = '';
  for (let i = 0; i < bytes.length; i += STEP) s += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
  return btoa(s);
}

async function handle(msg, sender) {
  const fromOwnPage = (sender.url || '').startsWith(OWN);
  switch (msg.type) {
    case 'rec-start': {
      if (!fromOwnPage) return { error: 'Not allowed.' };
      const cur = await getState();
      if (cur && cur.state === 'recording') return { error: 'A recording is already running.' };
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
      await ensureOffscreen();
      const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', streamId: msg.streamId, id });
      if (!r || !r.ok) { await closeOffscreen().catch(() => {}); return { error: (r && r.error) || "Couldn't start recording this tab." }; }
      await recDb.clear(); // only the latest recording is kept; the new one is written when recording stops
      await setState({ state: 'recording', id, title: String(msg.title || '').slice(0, 200), url: String(msg.url || '').slice(0, 1000), startedAt: Date.now(), mime: r.mime });
      return { ok: true };
    }
    case 'rec-stop': {
      if (!fromOwnPage) return { error: 'Not allowed.' };
      const cur = await getState();
      if (!cur || cur.state !== 'recording') return { error: 'Nothing is recording.' };
      const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' });
      await closeOffscreen().catch(() => {});
      if (!r || !r.ok) { await setState(null); return { error: (r && r.error) || 'The recording was lost.' }; }
      const next = { ...cur, state: 'ready', durationSec: r.durationSec, size: r.size, mime: r.mime };
      await setState(next);
      return { ok: true, rec: next };
    }
    case 'rec-ended': { // the tab was closed or its sound stopped on its own
      if (!fromOwnPage) return { error: 'Not allowed.' };
      const cur = await getState();
      await closeOffscreen().catch(() => {});
      if (cur && cur.state === 'recording') await setState(msg.ok ? { ...cur, state: 'ready', durationSec: msg.durationSec, size: msg.size, mime: msg.mime } : null);
      return { ok: true };
    }
    case 'rec-discard': {
      if (!fromOwnPage) return { error: 'Not allowed.' };
      const cur = await getState();
      if (cur && cur.state === 'recording') { await chrome.runtime.sendMessage({ target: 'offscreen', type: 'cancel' }).catch(() => {}); await closeOffscreen().catch(() => {}); }
      await recDb.clear(); await setState(null);
      return { ok: true };
    }
    case 'get-rec': { // asked for by bridge.js on the app page
      if (!(sender.url || '').startsWith(APP_BASE)) return { error: 'Not allowed.' };
      const rec = await recDb.get(String(msg.id));
      if (!rec) return { error: "That recording isn't in the extension any more. Record again." };
      const cur = await getState();
      return { ok: true, title: (cur && cur.id === rec.id ? cur.title : '') || '', url: (cur && cur.id === rec.id ? cur.url : '') || '', mime: rec.mime, base64: toBase64(await rec.blob.arrayBuffer()) };
    }
  }
  return { error: 'Unknown message.' };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.target === 'offscreen' || !msg.type) return; // not for this worker
  handle(msg, sender).then(reply).catch((e) => reply({ error: e && e.message ? e.message : String(e) }));
  return true;
});
