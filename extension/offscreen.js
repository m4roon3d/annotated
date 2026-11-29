// Records the audio of one tab. Chrome only lets an extension hold a tab's audio stream from a page, so this hidden page does it.
// Messages (all with target: 'offscreen'): start { streamId, id }, stop, cancel.
let recorder = null, stream = null, audioCtx = null, chunks = [], startedAt = 0, recId = null, mimeType = '';
let stopping = false, cancelled = false, finishing = null;

const pickMime = () => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) || '';

async function start(streamId, id) {
  const s = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }, video: false });
  return startFromStream(s, id);
}

// Split out so the recorder can be exercised with any audio stream.
function startFromStream(s, id) {
  if (recorder && recorder.state !== 'inactive') throw new Error('A recording is already running.');
  stream = s; recId = id; chunks = []; stopping = false; cancelled = false; finishing = null;
  // Capturing a tab silences it for the listener, so play the sound back out loud.
  audioCtx = new AudioContext();
  audioCtx.createMediaStreamSource(s).connect(audioCtx.destination);
  mimeType = pickMime();
  // Speech needs little: 32 kbps keeps an hour of audio near 14 MB, which is what Gemini accepts in one request.
  recorder = new MediaRecorder(s, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32000 });
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  recorder.onstop = () => {
    finish().then((res) => { if (!stopping && !cancelled) chrome.runtime.sendMessage({ type: 'rec-ended', ...res }).catch(() => {}); });
  };
  // If the tab is closed the stream ends by itself; keep what was recorded so far.
  s.getAudioTracks().forEach((t) => t.addEventListener('ended', () => { if (recorder && recorder.state !== 'inactive') recorder.stop(); }));
  recorder.start(5000);
  startedAt = Date.now();
  return { ok: true, mime: recorder.mimeType };
}

function release() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (audioCtx) audioCtx.close().catch(() => {});
  stream = null; audioCtx = null;
}

function finish() {
  finishing ||= (async () => {
    const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    release();
    if (cancelled || !chunks.length) return { ok: false, error: 'Nothing was recorded.' };
    const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
    chunks = [];
    await recDb.put({ id: recId, blob, mime: blob.type, durationSec, createdAt: Date.now() });
    return { ok: true, id: recId, mime: blob.type, size: blob.size, durationSec };
  })();
  return finishing;
}

async function stop() {
  if (!recorder) return { ok: false, error: 'Nothing is recording.' };
  stopping = true;
  if (recorder.state !== 'inactive') {
    await new Promise((resolve) => { recorder.addEventListener('stop', resolve, { once: true }); recorder.stop(); });
  }
  return finish();
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.target !== 'offscreen') return;
  (async () => {
    if (msg.type === 'start') return start(msg.streamId, msg.id);
    if (msg.type === 'stop') return stop();
    if (msg.type === 'cancel') { cancelled = true; stopping = true; if (recorder && recorder.state !== 'inactive') recorder.stop(); release(); return { ok: true }; }
    return { ok: false, error: 'Unknown message.' };
  })().then(reply).catch((e) => reply({ ok: false, error: e && e.message ? e.message : String(e) }));
  return true; // reply asynchronously
});
