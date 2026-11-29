// Recordings live in this extension's own IndexedDB so the offscreen page (which records), the background worker (which hands them to the app) and the popup (which can save a copy) can all reach them.
const recDb = {
  open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('annotated-rec', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('rec', { keyPath: 'id' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  async run(mode, fn) {
    const db = await this.open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('rec', mode);
        const req = fn(tx.objectStore('rec'));
        tx.oncomplete = () => resolve(req && 'result' in req ? req.result : undefined);
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Storage failed.'));
      });
    } finally { db.close(); }
  },
  put(rec) { return this.run('readwrite', (s) => s.put(rec)); },
  get(id) { return this.run('readonly', (s) => s.get(id)); },
  clear() { return this.run('readwrite', (s) => s.clear()); },
};
