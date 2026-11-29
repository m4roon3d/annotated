const APP_BASE = 'https://m4roon3d.github.io/annotated/'; // Keep in sync with content.js
const $ = (id) => document.getElementById(id);
let current = null, tab = null, recTimer = null;

const openApp = (items) => chrome.tabs.create({ url: `${APP_BASE}#td=${encodeURIComponent(JSON.stringify({ v: 1, items }))}` });

async function render() {
  const { queue = [] } = await chrome.storage.local.get('queue');
  $('saved-title').textContent = `Saved (${queue.length})`;
  $('saved').innerHTML = '';
  queue.slice(0, 30).forEach((q) => { const li = document.createElement('li'); li.textContent = q.title || q.id; $('saved').appendChild(li); });
  $('btn-run').disabled = queue.length === 0;
  $('btn-run').textContent = queue.length ? `Analyze ${queue.length} saved` : 'Analyze saved videos';
  $('btn-clear').hidden = queue.length === 0;
}

async function init() {
  render();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  renderRec();
  try { current = await chrome.tabs.sendMessage(tab.id, { type: 'collect' }); } catch { current = null; }
  if (current) {
    $('here').textContent = current.title || 'This video';
    $('btn-study').disabled = $('btn-save').disabled = false;
  } else if (/youtube\.com/.test(tab?.url || '')) {
    $('here').textContent = 'Open a video or Short. If you just installed the extension, reload this tab first.';
  }
}

$('btn-study').addEventListener('click', () => { openApp([current]); window.close(); });
$('btn-save').addEventListener('click', async () => {
  const { queue = [] } = await chrome.storage.local.get('queue');
  if (!queue.some((q) => q.id === current.id)) queue.push({ ...current, transcript: (current.transcript || '').slice(0, 150000) });
  await chrome.storage.local.set({ queue });
  $('msg').textContent = 'Saved.';
  render();
});
$('btn-run').addEventListener('click', async () => {
  const { queue = [] } = await chrome.storage.local.get('queue');
  if (!queue.length) return;
  openApp(queue);
  await chrome.storage.local.set({ queue: [] }); // the app keeps its own saved list from here
  window.close();
});
$('btn-clear').addEventListener('click', async () => { await chrome.storage.local.set({ queue: [] }); $('msg').textContent = 'Cleared.'; render(); });

// ---- Recording a tab's audio (see background.js and offscreen.js)
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const say = (t) => { $('msg').textContent = t; };
async function renderRec() {
  const { rec = null } = await chrome.storage.local.get('rec');
  clearInterval(recTimer);
  const url = tab?.url || '';
  const canRecord = /^https?:/.test(url) && !/chromewebstore\.google\.com|chrome\.google\.com\/webstore/.test(url);
  const recording = rec?.state === 'recording', ready = rec?.state === 'ready';
  $('btn-rec').hidden = !!rec; $('btn-rec').disabled = !canRecord;
  $('btn-rec-stop').hidden = !recording;
  $('btn-rec-send').hidden = $('btn-rec-save').hidden = !ready;
  $('btn-rec-discard').hidden = !rec;
  $('rec-note').hidden = !!rec;
  if (recording) {
    const tick = () => { $('rec-status').textContent = `Recording "${rec.title || 'this tab'}": ${fmtTime(Math.floor((Date.now() - rec.startedAt) / 1000))}. You can close this popup; the recording keeps going.`; };
    tick(); recTimer = setInterval(tick, 1000);
  } else if (ready) $('rec-status').textContent = `Recording ready: ${fmtTime(rec.durationSec || 0)}, ${((rec.size || 0) / 1048576).toFixed(1)} MB.`;
  else $('rec-status').textContent = canRecord ? '' : 'Open a normal web page to record it.';
}
async function sendRecording() {
  const { rec } = await chrome.storage.local.get('rec');
  if (!rec) return;
  chrome.tabs.create({ url: `${APP_BASE}#rec=${rec.id}` });
  window.close();
}
$('btn-rec').addEventListener('click', async () => {
  $('btn-rec').disabled = true; say('');
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const r = await chrome.runtime.sendMessage({ type: 'rec-start', streamId, title: tab.title || '', url: tab.url || '' });
    if (r && r.error) throw new Error(r.error);
    say('Recording. Play the video in this tab; reopen this popup to stop.');
  } catch (e) { say(e.message || "Couldn't start recording."); }
  renderRec();
});
$('btn-rec-stop').addEventListener('click', async () => {
  $('btn-rec-stop').disabled = true;
  const r = await chrome.runtime.sendMessage({ type: 'rec-stop' });
  if (r && r.error) { say(r.error); $('btn-rec-stop').disabled = false; renderRec(); return; }
  sendRecording();
});
$('btn-rec-send').addEventListener('click', sendRecording);
$('btn-rec-save').addEventListener('click', async () => {
  const { rec } = await chrome.storage.local.get('rec');
  const row = rec && await recDb.get(rec.id);
  if (!row) { say("That recording isn't stored any more."); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(row.blob);
  a.download = `${(rec.title || 'recording').replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 50) || 'recording'}.${/mp4/.test(row.mime) ? 'm4a' : 'webm'}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});
$('btn-rec-discard').addEventListener('click', async () => { await chrome.runtime.sendMessage({ type: 'rec-discard' }); say('Discarded.'); renderRec(); });

init();
