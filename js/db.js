(() => {
  'use strict';
  const bus = typeof BroadcastChannel === 'function' ? new BroadcastChannel('vhgg') : null;
  const events = new EventTarget();
  const notify = change => events.dispatchEvent(new CustomEvent('change', {detail: change}));
  bus?.addEventListener('message', event => notify(event.data));
  let connection;

  function open() {
    return connection ||= new Promise((resolve, reject) => {
      const request = indexedDB.open('van-hanh-gg', 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('docs', {keyPath: ['app', 'col', 'id']})
          .createIndex('ac', ['app', 'col']);
        db.createObjectStore('assets', {keyPath: 'id'});
        db.createObjectStore('meta', {keyPath: 'k'});
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = null; };
        db.onclose = () => { connection = null; };
        resolve(db);
      };
    }).catch(error => { connection = null; throw error; });
  }

  function result(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function read(store, query) {
    return result(query((await open()).transaction(store).objectStore(store)));
  }

  async function write(stores, action, changes = []) {
    const tx = (await open()).transaction(stores, 'readwrite');
    await new Promise((resolve, reject) => {
      let failure;
      const abort = error => { failure = error; tx.abort(); };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(failure || tx.error || new Error('Giao dịch bị hủy.'));
      try { action(tx, abort); }
      catch (error) { abort(error); }
    });
    for (const change of changes) {
      notify(change);
      bus?.postMessage(change);
    }
  }

  function docChanges(list, apps) {
    const keys = new Map(apps.map(app => [app, new Set([null])]));
    for (const {app, col} of list) {
      if (!keys.has(app)) keys.set(app, new Set());
      if (!keys.get(app).has(null)) keys.get(app).add(col);
    }
    return [...keys].flatMap(([app, cols]) => [...cols].map(col => ({app, col})));
  }

  // Keep replacement and inserts together so failed imports preserve existing data.
  function putMany(list, {replaceApps = [], assets = [], replaceAssets = false} = {}) {
    const hasAssets = replaceAssets || assets.length > 0;
    const stores = hasAssets ? ['docs', 'meta', 'assets'] : ['docs', 'meta'];
    const changes = docChanges(list, replaceApps);
    if (hasAssets) changes.push({app: null, col: 'assets'});
    return write(stores, (tx, abort) => {
      const docs = tx.objectStore('docs');
      for (const app of replaceApps) {
        docs.delete(IDBKeyRange.bound([app], [app, []], false, true));
      }
      const who = tx.objectStore('meta').get('toi-la-ai');
      who.onsuccess = () => {
        try {
          const updatedAt = new Date().toISOString();
          const by = who.result?.v ?? null;
          for (const {app, col, id, data} of list) docs.put({app, col, id, data, updatedAt, by});
        } catch (error) { abort(error); }
      };
      if (hasAssets) {
        const store = tx.objectStore('assets');
        if (replaceAssets) store.clear();
        for (const {id, blob, type} of assets) store.put(assetRecord(id, blob, type));
      }
    }, changes);
  }

  function assetRecord(id, blob, type) {
    return {id, blob, type: type || blob.type || 'application/octet-stream',
      size: blob.size, at: new Date().toISOString()};
  }

  const meta = {
    get: async k => (await read('meta', store => store.get(k)))?.v,
    set: (k, v) => write('meta', tx => tx.objectStore('meta').put({k, v}), [{app: null, col: 'meta'}])
  };
  const asset = {
    get: id => read('assets', store => store.get(id)),
    list: () => read('assets', store => store.getAll()),
    put: (id, blob, type) => write('assets', tx => tx.objectStore('assets').put(assetRecord(id, blob, type)),
      [{app: null, col: 'assets'}]),
    delete: id => write('assets', tx => tx.objectStore('assets').delete(id), [{app: null, col: 'assets'}]),
    count: () => read('assets', store => store.count()),
    async totalBytes() {
      const db = await open();
      return new Promise((resolve, reject) => {
        let total = 0;
        const cursor = db.transaction('assets').objectStore('assets').openCursor();
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          if (!cursor.result) { resolve(total); return; }
          total += cursor.result.value.size;
          cursor.result.continue();
        };
      });
    }
  };

  window.GGDB = {
    open, events, asset, meta, putMany,
    all: (app, col) => read('docs', store => store.index('ac').getAll([app, col])),
    put: (app, col, id, data) => putMany([{app, col, id, data}]),
    del: (app, col, id) => write('docs', tx => tx.objectStore('docs').delete([app, col, id]), [{app, col}]),
    clearApp: app => putMany([], {replaceApps: [app]}),
    async backupData(withAssets) {
      const stores = withAssets ? ['docs', 'meta', 'assets'] : ['docs', 'meta'];
      const tx = (await open()).transaction(stores);
      const [docs, who, assets] = await Promise.all([
        result(tx.objectStore('docs').getAll()),
        result(tx.objectStore('meta').get('toi-la-ai')),
        withAssets ? result(tx.objectStore('assets').getAll()) : []
      ]);
      return {docs, assets, by: who?.v};
    },
    async counts() {
      const keys = await read('docs', store => store.getAllKeys());
      const counts = Object.create(null);
      for (const [app, col] of keys) {
        const tables = counts[app] ||= Object.create(null);
        tables[col] = (tables[col] || 0) + 1;
      }
      return counts;
    },
    async persist() {
      const granted = (await navigator.storage?.persist?.()) ?? false;
      await meta.set('persist', granted);
      return granted;
    },
    async estimate() { return (await navigator.storage?.estimate?.()) ?? {}; }
  };
})();
