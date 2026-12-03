'use strict';

const PREFIX = 'vhgg-';
const VERSION = 'v2';
const APP_CACHE = PREFIX + VERSION + '-app';
const CDN_CACHE = PREFIX + VERSION + '-cdn';
const base = new URL(self.registration.scope);
const local = [
  'index.html', 'ky-thuat.html', 'nhat-ky.html', 'js/db.js', 'js/kho.js', 'js/trang-tam.js', 'js/goi-nhat-ky.js',
  'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon.svg'
];
const cdnHosts = new Set(['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com']);
const scripts = [
  'xlsx/0.18.5/xlsx.full.min.js', 'exceljs/4.4.0/exceljs.min.js', 'jszip/3.10.1/jszip.min.js',
  'pdf.js/3.11.174/pdf.min.js', 'pdf.js/3.11.174/pdf.worker.min.js',
  'pptxgenjs/3.12.0/pptxgen.bundle.js', 'html2canvas/1.4.1/html2canvas.min.js',
  'jspdf/2.5.1/jspdf.umd.min.js'
].map(path => 'https://cdnjs.cloudflare.com/ajax/libs/' + path);
scripts.push('https://cdn.jsdelivr.net/npm/docx@8.5.0/build/index.umd.js');
const fonts = [
  'Be+Vietnam+Pro:wght@400;500;600;700&family=JetBrains+Mono:wght@500;600',
  'Be+Vietnam+Pro:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;700',
  'Be+Vietnam+Pro:wght@400;500;600;700;800'
].map(family => 'https://fonts.googleapis.com/css2?family=' + family + '&display=swap');

async function cacheNetwork(cache, request) {
  const response = await fetch(request);
  if (response.ok || response.type === 'opaque') {
    try { await cache.put(request, response.clone()); }
    catch (error) { console.warn('Không ghi được bộ nhớ đệm', error); }
  }
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    await cache.addAll(local.map(path => new Request(new URL(path, base), {cache: 'reload'})));
    const cdn = await caches.open(CDN_CACHE);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const warm = (url, mode) => cacheNetwork(cdn, new Request(url, {mode, signal: controller.signal}));
    try {
      await Promise.allSettled([
        ...scripts.map(url => warm(url, 'cors').catch(() => warm(url, 'no-cors'))),
        ...fonts.map(async url => {
          const css = await (await warm(url, 'cors')).text();
          const sources = new Set(Array.from(css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g), m => m[1]));
          await Promise.allSettled([...sources].map(source => warm(source, 'cors')));
        })
      ]);
    } finally { clearTimeout(timeout); }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== APP_CACHE && key !== CDN_CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

function getAsset(id) {
  return new Promise((resolve, reject) => {
    // The window owns schema creation. Abort if the database has not been initialized.
    const open = indexedDB.open('van-hanh-gg');
    open.onupgradeneeded = () => open.transaction.abort();
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('assets');
        const request = tx.objectStore('assets').get(id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        tx.oncomplete = tx.onabort = () => db.close();
      } catch (error) { db.close(); reject(error); }
    };
  });
}

async function serveBlob(request, id) {
  let asset;
  try { asset = await getAsset(id); }
  catch (error) {
    if (error.name !== 'AbortError') return new Response('Lỗi đọc kho tệp', {status: 500});
  }
  if (!asset) return new Response('Không tìm thấy tệp', {status: 404});
  const {blob, type} = asset;
  const headers = new Headers({'Content-Type': type, 'Content-Length': blob.size,
    'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff'});
  if (/(html|xml)/i.test(type)) headers.set('Content-Security-Policy', 'sandbox');
  const range = request.headers.get('Range')?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, blob.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), blob.size - 1) : blob.size - 1;
    if (start > end) return new Response(null, {status: 416, headers: {'Content-Range': 'bytes */' + blob.size}});
    headers.set('Content-Range', `bytes ${start}-${end}/${blob.size}`);
    headers.set('Content-Length', end - start + 1);
    return new Response(request.method === 'HEAD' ? null : blob.slice(start, end + 1), {status: 206, headers});
  }
  return new Response(request.method === 'HEAD' ? null : blob, {headers});
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  const blob = url.pathname.match(/\/_blob\/([0-9a-f]{32})$/);
  if (url.origin === base.origin && blob && ['GET', 'HEAD'].includes(request.method)) {
    event.respondWith(serveBlob(request, blob[1]));
    return;
  }
  if (request.method !== 'GET' || url.hostname === 'api.open-meteo.com') return;
  if (cdnHosts.has(url.hostname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CDN_CACHE);
      const cached = await cache.match(request);
      if (cached && (cached.type !== 'opaque' || request.mode === 'no-cors')) return cached;
      return cacheNetwork(cache, request);
    })());
    return;
  }
  if (!url.href.startsWith(base.href)) return;
  const cache = caches.open(APP_CACHE);
  const update = cache.then(opened => cacheNetwork(opened, request));
  event.waitUntil(update.catch(() => {}));
  event.respondWith((async () => {
    const opened = await cache;
    const cached = await opened.match(request, {ignoreSearch: true});
    if (cached) return cached;
    try { return await update; }
    catch {
      if (request.mode === 'navigate' && url.pathname === base.pathname) {
        return opened.match(new URL('index.html', base));
      }
      return new Response('Tệp chưa có trong bộ nhớ ngoại tuyến.', {status: 503});
    }
  })());
});
