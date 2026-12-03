(() => {
  'use strict';
  const db = window.GGDB;
  const app = 'nk';
  const marker = 'goi-da-nhap';
  const columns = {
    items: 'Việc/lỗi', logs: 'Nhật ký', equip: 'Thiết bị', roomdocs: 'Hồ sơ phòng', people: 'Nhân sự',
    files: 'Hồ sơ', dcats: 'Hạng mục', progress: 'Tiến độ', wx: 'Thời tiết'
  };
  const photoArrays = new Set(['photos', 'after', 'issuesPhotos', 'notePhotos', 'ph']);
  const photoSingles = new Set(['photo', 'cccdFront', 'cccdBack', 'img', 'xlsx']);
  const attachmentArrays = new Set(['files', 'docs', 'scans']);
  const hex = /^[0-9a-f]{32}$/;
  const keyPattern = /^[A-Za-z0-9_-]{1,120}$/;
  const statuses = {viec: ['mo', 'dang', 'xong'], loi: ['mo', 'giao', 'dasua', 'dong'], dk: ['dk', 'chuyen']};
  const logArrays = ['works', 'accepts', 'mats', 'dirs', 'crewRows', 'people', 'photos', 'floors',
    'issuesPhotos', 'notePhotos', 'plan'];
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const canonical = value => JSON.stringify(value, (_, part) => object(part)
    ? Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]])) : part);
  const same = (a, b) => canonical(a) === canonical(b);
  const union = (a, b) => [...new Set([...(a || []), ...b])];
  const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const text = value => typeof value === 'string' && value.trim();
  const requireThat = (condition, message) => { if (!condition) throw new Error(message); };
  const localDate = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Ho_Chi_Minh'});
  const today = () => localDate.format(new Date());
  const dayOf = value => date(value) ? value
    : text(value) && Number.isFinite(Date.parse(value)) ? localDate.format(new Date(value)) : '';
  const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    value => value.toString(16).padStart(2, '0')).join('');

  function validateTree(value, ids) {
    if (typeof value === 'number') requireThat(Number.isFinite(value), 'Số trong gói không hợp lệ.');
    // Some legacy templates interpolate fields directly. Reject markup and attribute delimiters there.
    if (typeof value === 'string') requireThat(!/[<>"'`\\\u0000-\u0008\u000b\u000c\u000e-\u001f]|&(?:#|[A-Za-z]+;)/.test(value),
      'Dữ liệu bản ghi chứa ký tự HTML hoặc ký tự điều khiển. Hãy dùng dấu câu Unicode.');
    if (!value || typeof value !== 'object') return;
    const checkId = id => requireThat(typeof id === 'string' && hex.test(id) && ids.has(id),
      'Ảnh hoặc tệp tham chiếu thiếu trong gói, hoặc mã ảnh không hợp lệ.');
    for (const [key, child] of Object.entries(value)) {
      requireThat(!['__proto__', 'constructor', 'prototype'].includes(key) && !/[<>"'`\\\u0000-\u001f]|&(?:#|[A-Za-z]+;)/.test(key),
        'Tên trường không hợp lệ.');
      if (photoArrays.has(key)) {
        requireThat(Array.isArray(child), 'Danh sách ảnh không hợp lệ.');
        child.forEach(checkId);
      } else if (photoSingles.has(key) && child) {
        checkId(child);
      } else if (key === 'sp') {
        requireThat(object(child), 'Bản đồ ảnh theo giai đoạn không hợp lệ.');
        Object.keys(child).forEach(checkId);
      } else if (attachmentArrays.has(key)) {
        requireThat(Array.isArray(child), 'Danh sách tệp không hợp lệ.');
        child.forEach(entry => checkId(object(entry) ? entry.id : entry));
      }
      validateTree(child, ids);
    }
  }

  async function checkJpeg(blob, bytes) {
    requireThat(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      && bytes.at(-2) === 255 && bytes.at(-1) === 217, 'Tệp ảnh phải là JPEG.');
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      requireThat(Math.max(image.naturalWidth, image.naturalHeight) <= 1600, 'Cạnh dài ảnh vượt 1600 px.');
    } finally { URL.revokeObjectURL(url); }
  }

  async function readPackage(file, loadZip) {
    requireThat(/\.zip$/i.test(file.name), 'Hãy chọn tệp .zip.');
    requireThat(file.size <= 100 * 1024 * 1024, 'Gói vượt 100 MB.');
    const bytes = await file.arrayBuffer();
    const hash = await digest(bytes);
    if ((await db.meta.get(marker))?.[hash]) return {name: file.name, hash};
    const zip = await (await loadZip()).loadAsync(bytes);
    const entry = zip.file('goi.json');
    requireThat(entry?.unsafeOriginalName === 'goi.json', 'Gói thiếu goi.json ở thư mục gốc.');
    const manifest = JSON.parse(await entry.async('string'));
    requireThat(object(manifest) && manifest.loai === 'goi-nhat-ky' && manifest.v === 1
      && typeof manifest.taoLuc === 'string' && Number.isFinite(Date.parse(manifest.taoLuc))
      && manifest.nguoiTao === 'claude' && typeof manifest.ghiChu === 'string'
      && Array.isArray(manifest.docs) && manifest.docs.length && Array.isArray(manifest.anh),
    'goi.json không đúng định dạng gói Nhật ký v1.');
    const ids = new Set();
    let total = 0;
    for (const photo of manifest.anh) {
      requireThat(object(photo) && typeof photo.id === 'string' && hex.test(photo.id) && !ids.has(photo.id)
        && photo.type === 'image/jpeg' && Number.isSafeInteger(photo.size) && photo.size > 0,
      'Khai báo ảnh không hợp lệ hoặc trùng mã.');
      ids.add(photo.id);
      total += photo.size;
      requireThat(total <= 100 * 1024 * 1024, 'Ảnh trong gói vượt 100 MB.');
    }
    for (const [name, member] of Object.entries(zip.files)) {
      requireThat(name === 'goi.json' || (name === 'anh/' && member.dir)
        || (!member.dir && name === member.unsafeOriginalName && name.startsWith('anh/') && ids.has(name.slice(4))),
      'Gói chứa đường dẫn hoặc tệp ngoài đặc tả.');
    }
    const keys = new Set();
    for (const row of manifest.docs) {
      requireThat(object(row) && typeof row.col === 'string' && Object.hasOwn(columns, row.col)
        && typeof row.id === 'string' && keyPattern.test(row.id)
        && !['__proto__', 'constructor', 'prototype'].includes(row.id)
        && ['them', 'capNhat', 'vaTruong'].includes(row.cheDo) && object(row.data)
        && !Object.hasOwn(row.data, 'id'), 'Bản ghi gói không hợp lệ.');
      const key = row.col + '/' + row.id;
      requireThat(!keys.has(key), 'Một gói chỉ được ghi một lần cho mỗi bảng và mã.');
      keys.add(key);
      if (['logs', 'wx'].includes(row.col)) requireThat(date(row.id), 'Mã nhật ký hoặc thời tiết phải là ngày hợp lệ.');
      validateTree(row.data, ids);
    }
    const assets = [];
    for (const {id, type, size} of manifest.anh) {
      const member = zip.file('anh/' + id);
      requireThat(member, 'Thiếu tệp ảnh ' + id + '.');
      const data = await member.async('uint8array');
      requireThat(data.length === size, 'Kích thước ảnh sai so với goi.json.');
      const blob = new Blob([data], {type});
      await checkJpeg(blob, data);
      const existing = await db.asset.get(id);
      if (existing) requireThat(await digest(await existing.blob.arrayBuffer()) === await digest(data),
        'Mã ảnh đã nằm trên máy với nội dung khác.');
      assets.push({id, type, size, blob, existingAt: existing?.at});
    }
    return {name: file.name, hash, docs: manifest.docs, assets, note: manifest.ghiChu};
  }

  function mergeWorks(before, incoming) {
    const rows = [...(before || [])];
    for (const row of incoming) {
      requireThat(object(row), 'Dòng công việc phải là một đối tượng.');
      const index = rows.findIndex(old => row.itemId
        ? old.itemId === row.itemId && old.floor === row.floor && old.area === row.area
        : !old.itemId && ['floor', 'area', 'cat', 'company', 'text'].every(key => (old[key] || '') === (row[key] || '')));
      if (index < 0) rows.push(row);
      else rows[index] = mergeFields(rows[index], row);
    }
    return rows;
  }

  function mergeFields(before, patch, log = false) {
    const data = {...before};
    for (const [key, value] of Object.entries(patch)) {
      if (photoArrays.has(key) || (log && key === 'floors' && Array.isArray(value))) {
        data[key] = union(data[key], value);
      } else if (log && key === 'works' && Array.isArray(value)) {
        data[key] = mergeWorks(data[key], value);
      } else if (object(value) && object(data[key])) {
        data[key] = mergeFields(data[key], value);
      } else {
        data[key] = value;
      }
    }
    return data;
  }

  function validateRecord({col, id}, data) {
    if (col === 'logs') {
      requireThat(data.date === id && logArrays.every(key => !Object.hasOwn(data, key) || Array.isArray(data[key]))
        && (data.works || []).every(row => object(row) && text(row.floor) && text(row.area))
        && ['am', 'pm'].every(key => !data[key] || ['nang', 'ram', 'mua'].includes(data[key])),
      'Nhật ký cần date trùng mã ngày, danh sách và thời tiết đúng định dạng.');
      for (const row of data.crewRows || []) {
        requireThat(object(row) && text(row.company) && text(row.role) && Number.isInteger(Number(row.n))
          && Number(row.n) >= 0, 'Dòng nhân lực cần nhà thầu, vai trò và số người nguyên không âm.');
      }
    }
    if (col === 'items') requireThat(Object.hasOwn(statuses, data.kind) && statuses[data.kind].includes(data.status)
      && ['floor', 'area', 'cat', 'title'].every(key => text(data[key]))
      && (data.kind !== 'loi' || ['cao', 'tb', 'thap'].includes(data.sev)),
    'Việc/lỗi cần vị trí, hạng mục, tiêu đề, trạng thái và mức lỗi hợp lệ.');
  }

  function evaluate(pack, records, imported) {
    if (imported?.[pack.hash]) return {duplicate: true, rows: []};
    requireThat(pack.docs, 'Lịch sử nhập đã thay đổi. Hãy chọn lại tệp.');
    const rows = pack.docs.map((row, index) => {
      const before = records[index]?.data;
      let data = row.data;
      if (row.cheDo === 'them' && before) data = before;
      if (row.cheDo === 'vaTruong') data = mergeFields(before, data, row.col === 'logs');
      if (data !== before) validateRecord(row, data);
      const state = same(before, data) ? 'skip' : before ? 'update' : 'add';
      return {...row, data, state, occupied: row.cheDo === 'them' && state === 'skip' && !same(row.data, data)};
    });
    return {duplicate: false, rows};
  }

  function request(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // Use the shared connection. Its bulk API does not support read/merge plus a meta write in one transaction.
  async function transact(pack, preview) {
    const commit = preview !== undefined;
    const connection = await db.open();
    const stores = commit ? ['docs', 'meta', 'assets'] : ['docs', 'meta'];
    const tx = connection.transaction(stores, commit ? 'readwrite' : 'readonly');
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('Giao dịch bị hủy.'));
    });
    const docs = tx.objectStore('docs');
    const meta = tx.objectStore('meta');
    let plan;
    try {
      const assets = commit ? tx.objectStore('assets') : null;
      const [records, history, who, existing] = await Promise.all([
        Promise.all((pack.docs || []).map(row => request(docs.get([app, row.col, row.id])))),
        request(meta.get(marker)),
        commit ? request(meta.get('toi-la-ai')) : null,
        commit ? Promise.all(pack.assets.map(({id}) => request(assets.get(id)))) : []
      ]);
      plan = evaluate(pack, records, history?.v);
      if (commit && !plan.duplicate) {
        requireThat(same(plan, preview), 'Dữ liệu đã thay đổi sau khi xem trước. Hãy chọn lại gói.');
        const updatedAt = new Date().toISOString();
        pack.assets.forEach(({id, blob, type, size, existingAt}, index) => {
          const old = existing[index];
          requireThat(old ? old.at === existingAt && old.size === size : existingAt === undefined,
            'Ảnh trên máy đã thay đổi. Hãy chọn lại gói.');
          if (!old) assets.put({id, blob, type, size, at: updatedAt});
        });
        for (const {col, id, data, state} of plan.rows) {
          if (state !== 'skip') docs.put({app, col, id, data, updatedAt, by: who?.v ?? null});
        }
        meta.put({k: marker, v: {...history?.v, [pack.hash]: updatedAt}});
      }
    } catch (error) {
      if (commit) {
        try { tx.abort(); } catch (abortError) {
          if (abortError.name !== 'InvalidStateError') throw abortError;
        }
      }
      await done.catch(() => {});
      throw error;
    }
    await done;
    if (commit && !plan.duplicate) {
      const bus = typeof BroadcastChannel === 'function' ? new BroadcastChannel('vhgg') : null;
      const changes = [...new Set(plan.rows.filter(row => row.state !== 'skip').map(row => row.col))]
        .map(col => ({app, col}));
      if (pack.assets.length) changes.push({app: null, col: 'assets'});
      changes.push({app: null, col: 'meta'});
      for (const change of changes) {
        db.events.dispatchEvent(new CustomEvent('change', {detail: change}));
        bus?.postMessage(change);
      }
      bus?.close();
    }
    return plan;
  }

  function summary({rows}) {
    const count = state => rows.filter(row => row.state === state).length;
    return count('add') + ' thêm mới · ' + count('update') + ' cập nhật · ' + count('skip') + ' bỏ qua';
  }

  function describe({col, id, data, state, occupied}) {
    const list = value => Array.isArray(value) ? value : [];
    const places = [data, ...list(data.works), ...list(data.accepts), ...list(data.dirs)]
      .filter(row => row?.floor).map(row => [row.floor, row.area].filter(Boolean).join(' / '));
    for (const floor of list(data.floors)) {
      if (!places.some(place => place === floor || place.startsWith(floor + ' / '))) places.push(floor);
    }
    const day = dayOf(data.date) || dayOf(data.created) || dayOf(data.updated);
    return [columns[col] + ' / ' + id, day === id ? '' : day,
      [...new Set(places)].join(', '), data.title,
      occupied ? 'Bỏ qua (mã đã tồn tại)' : {add: 'Thêm', update: 'Cập nhật', skip: 'Bỏ qua (y hệt)'}[state]]
      .filter(Boolean).join(' · ');
  }

  async function importFiles(files, {loadZip, notice, progress, confirm}) {
    const results = [];
    for (const file of files) {
      notice('Đang kiểm tra ' + file.name + '…');
      progress();
      try {
        const pack = await readPackage(file, loadZip);
        const plan = await transact(pack);
        if (plan.duplicate) results.push(file.name + ' đã nhập trước đó.');
        else if (!await confirm(pack.name, pack.note, summary(plan), plan.rows.map(describe))) {
          results.push(file.name + ' đã hủy.');
        } else {
          const saved = await transact(pack, plan);
          results.push(file.name + (saved.duplicate ? ' đã nhập trước đó.' : ' đã nhập. ' + summary(saved) + '.'));
        }
      } catch (error) {
        results.push(file.name + ' gặp lỗi. ' + error.message);
      }
    }
    notice(results.join('\n'));
  }

  async function statusText() {
    const [items, logs] = await Promise.all([db.all(app, 'items'), db.all(app, 'logs')]);
    const end = today();
    const start = days => new Date(Date.parse(end) - (days - 1) * 86400000).toISOString().slice(0, 10);
    const visible = value => String(value ?? '').replace(/\s+/g, ' ').trim();
    const open = items.filter(({data}) => ['viec', 'loi'].includes(data.kind) && !['xong', 'dong'].includes(data.status)
      && [data.created, data.updated].map(dayOf).some(day => day >= start(30) && day <= end));
    const recent = logs.filter(({id}) => id >= start(7) && id <= end).sort((a, b) => b.id.localeCompare(a.id));
    return ['Trạng thái gửi Claude · ' + end, 'Việc/lỗi đang mở (30 ngày):',
      ...open.map(({id, data}) => [id, data.floor, data.area, data.title, data.status].map(visible).join(' | ')),
      'Nhật ký (7 ngày):', ...recent.map(({id}) => id + ' | ' + id)].join('\n');
  }

  window.GoiNhatKy = {importFiles, statusText};
})();
