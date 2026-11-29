// Runs on the annotated app page. When the app asks for a recording (it opens with #rec=<id>), fetch it from the extension and pass it to the page.
(function () {
  const sent = new Set();
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== 'annotated' || d.type !== 'want-rec' || !/^[\w-]{4,40}$/.test(d.id) || sent.has(d.id)) return;
    sent.add(d.id);
    const fail = (error) => { sent.delete(d.id); window.postMessage({ source: 'annotated-ext', type: 'recording', id: d.id, error }, '*'); };
    chrome.runtime.sendMessage({ type: 'get-rec', id: d.id }).then((res) => {
      if (!res || res.error) return fail((res && res.error) || 'The extension did not answer.');
      const bin = atob(res.base64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      window.postMessage({ source: 'annotated-ext', type: 'recording', id: d.id, title: res.title, url: res.url, mime: res.mime, buffer: bytes.buffer }, '*', [bytes.buffer]);
    }).catch(() => fail('The extension did not answer. Reload the extension and try again.'));
  });
})();
