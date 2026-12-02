(() => {
  'use strict';
  const app = document.currentScript.dataset.app;
  const db = window.GGDB;

  function storageError(error) {
    const code = {QuotaExceededError: 'quota_exceeded', DataError: 'invalid_argument',
      DataCloneError: 'invalid_argument'}[error.name] || 'unavailable';
    return Object.assign(new Error(error.message), {code, cause: error});
  }

  function collection(col) {
    return {
      doc: id => ({
        async set(obj) {
          try { await db.put(app, col, id, structuredClone(obj)); }
          catch (error) { throw storageError(error); }
        },
        async delete() {
          try { await db.del(app, col, id); }
          catch (error) { throw storageError(error); }
        }
      }),
      onSnapshot(cb, errCb) {
        let active = true;
        let running = false;
        let dirty = false;
        async function refresh() {
          dirty = true;
          if (running) return;
          running = true;
          try {
            while (active && dirty) {
              dirty = false;
              let rows;
              try { rows = await db.all(app, col); }
              catch (error) { if (active) errCb?.(storageError(error)); continue; }
              if (active) cb({
                docs: rows.map(({id, data}) => ({id, data: () => structuredClone(data)})),
                metadata: {hasPendingWrites: false}
              });
            }
          } finally { running = false; }
        }
        const change = ({detail}) => {
          if (detail.app === app && (detail.col === col || detail.col === null)) refresh();
        };
        const visible = () => { if (!document.hidden) refresh(); };
        db.events.addEventListener('change', change);
        document.addEventListener('visibilitychange', visible);
        refresh();
        return () => {
          active = false;
          db.events.removeEventListener('change', change);
          document.removeEventListener('visibilitychange', visible);
        };
      }
    };
  }

  const assets = {
    async upload(blob, opts) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      const contentType = opts?.type || blob.type || 'application/octet-stream';
      try { await db.asset.put(id, blob, contentType); }
      catch (error) { throw storageError(error); }
      return {id, url: '/_blob/' + id, sizeBytes: blob.size, contentType};
    },
    async list() {
      return (await db.asset.list()).map(({id, size, type}) =>
        ({id, url: '/_blob/' + id, sizeBytes: size, contentType: type}));
    },
    delete: id => db.asset.delete(id)
  };

  const downloads = {
    async save({filename, data}) {
      const blob = data instanceof Blob ? data : new Blob([data], {
        type: typeof data === 'string' ? 'text/plain;charset=utf-8' : 'application/octet-stream'
      });
      const files = [new File([blob], filename, {type: blob.type})];
      if (navigator.share && navigator.canShare?.({files})) {
        try { await navigator.share({files}); return; }
        catch (error) {
          if (error.name === 'AbortError') throw {code: 'declined'};
          if (error.name !== 'NotAllowedError') throw error;
        }
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  };

  window.claude = {
    async use(name) {
      switch (name) {
        case 'db': return {collection};
        case 'assets': return assets;
        case 'downloads': return downloads;
        default: return null;
      }
    }
  };

  if ('serviceWorker' in navigator) {
    const worker = navigator.serviceWorker;
    if (app && !worker.controller) {
      worker.addEventListener('controllerchange', () => {
        if (!worker.controller) return;
        const key = 'vhgg-sw-reload:' + location.pathname;
        try {
          if (sessionStorage.getItem(key)) return;
          sessionStorage.setItem(key, '1');
        } catch { return; }
        location.reload();
      }, {once: true});
    }
    worker.register('sw.js').catch(error => console.warn('Service worker Vận hành GG', error));
  }
})();
