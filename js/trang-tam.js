(() => {
  'use strict';
  const db = window.GGDB;
  const el = id => document.getElementById(id);
  const names = {kt: 'Kỹ thuật', nk: 'Nhật ký công trình'};
  const appIds = Object.keys(names);
  const day = 86400000;
  const mb = bytes => Number.isFinite(bytes) ? (bytes / 1048576).toLocaleString('vi-VN', {maximumFractionDigits: 2}) + ' MB' : 'Chưa rõ';
  const isMap = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const notice = message => { el('notice').textContent = message; };
  let zipLoader;
  let prepared;
  let busy = false;
  let refreshVersion = 0;

  function loadZip() {
    return zipLoader ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
      script.onload = () => resolve(window.JSZip);
      script.onerror = () => {
        script.remove();
        zipLoader = null;
        reject(new Error('Chưa tải được thư viện ZIP.'));
      };
      document.head.append(script);
    });
  }

  function progress(value) {
    const bar = el('progress');
    bar.hidden = false;
    if (value === undefined) bar.removeAttribute('value');
    else bar.value = value;
  }

  function paragraph(parent, message) {
    const p = document.createElement('p');
    p.textContent = message;
    parent.append(p);
  }

  function renderCounts(parent, counts) {
    parent.replaceChildren();
    const table = document.createElement('table');
    const header = table.createTHead().insertRow();
    for (const label of ['Bảng', 'Số dòng']) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      header.append(th);
    }
    const body = table.createTBody();
    for (const app of appIds) {
      for (const [col, count] of Object.entries(counts[app] ?? {})) {
        const row = body.insertRow();
        row.insertCell().textContent = names[app] + ' / ' + col;
        row.insertCell().textContent = count;
      }
    }
    if (body.rows.length) parent.append(table);
    else paragraph(parent, 'Không có bản ghi.');
  }

  async function refresh() {
    const version = ++refreshVersion;
    const [counts, count, bytes, estimate, persisted, last] = await Promise.all([
      db.counts(), db.asset.count(), db.asset.totalBytes(), db.estimate().catch(() => ({})),
      navigator.storage?.persisted?.().catch(() => undefined), db.meta.get('sao-luu-cuoi')
    ]);
    if (version !== refreshVersion) return;
    renderCounts(el('table-counts'), counts);
    el('storage').textContent = 'Đã dùng ' + mb(estimate.usage) + ' / Hạn mức ' + mb(estimate.quota);
    el('asset-count').textContent = count + ' ảnh/tệp · ' + mb(bytes);
    el('persist-state').textContent = persisted === true ? 'Đã được cấp lưu trữ lâu dài.' :
      persisted === false ? 'Chưa được cấp lưu trữ lâu dài.' : 'Trình duyệt chưa cung cấp trạng thái lưu trữ.';
    let reminder = 'Chưa có bản sao lưu. Hãy sao lưu dữ liệu.';
    if (last) {
      reminder = 'Sao lưu gần nhất ' + new Date(last).toLocaleString('vi-VN', {timeZone: 'Asia/Ho_Chi_Minh'}) +
        (Date.now() - Date.parse(last) > 7 * day ? '. Đã quá 7 ngày, hãy sao lưu lại.' : '.');
    }
    el('backup-reminder').textContent = reminder;
  }

  function readTables(plan, app, tables, allowMaps = false) {
    if (!isMap(tables)) throw new Error('Danh sách bảng không hợp lệ.');
    if (plan.apps.has(app)) throw new Error('Chỉ chọn một tệp dữ liệu cho mỗi app.');
    plan.apps.add(app);
    for (const [col, value] of Object.entries(tables)) {
      let rows;
      if (Array.isArray(value)) rows = value.map(row => [row?.id, row]);
      else if (allowMaps && isMap(value)) rows = Object.entries(value);
      else if (app === 'kt' && plan.legacy) continue;
      else throw new Error('Bảng không hợp lệ: ' + col);
      const ids = new Set();
      for (const [id, data] of rows) {
        if (typeof id !== 'string' || !id || !isMap(data) || ids.has(id) || (data.id != null && data.id !== id)) {
          throw new Error('Bản ghi thiếu mã, trùng mã hoặc không hợp lệ trong bảng ' + col + '.');
        }
        ids.add(id);
        plan.rows.push({app, col, id, data: {...data, id}});
      }
      plan.counts[app][col] = rows.length;
    }
    if (plan.legacy && !Object.keys(plan.counts[app]).length) throw new Error('Tệp không có bảng dữ liệu.');
  }

  function parseData(plan, raw) {
    if (!isMap(raw)) throw new Error('Tệp JSON không hợp lệ.');
    if (!plan.legacy) {
      if (raw.app !== 'van-hanh-gg' || raw.v !== 1 || !isMap(raw.data)) {
        throw new Error('Tệp sao lưu Vận hành GG không hợp lệ.');
      }
      for (const app of appIds) readTables(plan, app, raw.data[app]);
    } else if (raw.app === 'van-hanh-gg') {
      throw new Error('Hãy chọn Khôi phục để mở bản sao lưu Vận hành GG.');
    } else if (Object.hasOwn(raw, 'collections')) {
      readTables(plan, 'nk', raw.collections, true);
    } else {
      if (!['equipment', 'workorders', 'staff', 'roster', 'months', 'stock', 'disposals', 'jobs',
        'meetings', 'weekly', 'plans', 'pumpouts', 'compliance', 'recovered', 'daywork', 'evals']
        .some(col => Array.isArray(raw[col]))) throw new Error('Không nhận ra tệp sao lưu Kỹ thuật.');
      readTables(plan, 'kt', raw);
    }
  }

  function zipEntry(zip, path) {
    const entry = zip.file(path);
    if (!entry) throw new Error('Tệp ZIP thiếu ' + path + '.');
    return entry;
  }

  async function readZip(plan, file, onPart) {
    const JSZip = await loadZip();
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    if (!plan.legacy) {
      parseData(plan, JSON.parse(await zipEntry(zip, 'du-lieu.json').async('string')));
      plan.replaceAssets = true;
    }
    const index = JSON.parse(await zipEntry(zip, 'danh-sach.json').async('string'));
    if (!Array.isArray(index)) throw new Error('Danh sách ảnh không hợp lệ.');
    let done = 0;
    for (const item of index) {
      if (!item || typeof item.id !== 'string' || !/^[0-9a-f]{32}$/.test(item.id) ||
          typeof item.type !== 'string' || (item.type && !/^[\x20-\x7e]+$/.test(item.type))) {
        throw new Error('Mã hoặc loại ảnh/tệp không hợp lệ.');
      }
      const entry = zipEntry(zip, (plan.legacy ? '' : 'anh/') + item.id);
      const blob = await entry.async('blob');
      if (item.size != null && item.size !== blob.size) throw new Error('Dung lượng không khớp cho tệp ' + item.id + '.');
      plan.assets.set(item.id, {id: item.id, blob, type: item.type});
      onPart(++done / index.length);
    }
  }

  async function confirmPlan(plan) {
    const existing = await db.counts();
    const dialog = el('confirm');
    const preview = el('preview');
    el('confirm-title').textContent = plan.legacy ? 'Xác nhận nhập dữ liệu' : 'Xác nhận khôi phục';
    renderCounts(preview, plan.counts);
    for (const app of plan.apps) {
      if (Object.keys(existing[app] ?? {}).length) paragraph(preview, 'Thao tác này sẽ thay toàn bộ dữ liệu ' + names[app] + '.');
    }
    paragraph(preview, 'Ảnh/tệp trong gói: ' + plan.assets.size + '.');
    if (plan.replaceAssets) paragraph(preview, 'Kho ảnh/tệp trên máy sẽ được thay bằng kho trong bản sao lưu.');
    else if (plan.legacy && plan.assets.size) paragraph(preview, 'Ảnh/tệp trùng mã sẽ được ghi đè.');
    else if (!plan.legacy) paragraph(preview, 'Bản sao lưu chỉ chứa dữ liệu. Kho ảnh/tệp hiện tại được giữ lại.');
    dialog.returnValue = '';
    const decision = new Promise(resolve => dialog.addEventListener('close',
      () => resolve(dialog.returnValue === 'apply'), {once: true}));
    dialog.showModal();
    return decision;
  }

  async function importFiles(files, legacy) {
    const plan = {legacy, apps: new Set(), rows: [], assets: new Map(),
      counts: {kt: Object.create(null), nk: Object.create(null)}, replaceAssets: false};
    notice('Đang đọc tệp…');
    for (const [i, file] of files.entries()) {
      progress(i / files.length);
      if (/\.zip$/i.test(file.name)) await readZip(plan, file, fraction => progress((i + fraction) / files.length));
      else if (/\.json$/i.test(file.name)) parseData(plan, JSON.parse(await file.text()));
      else throw new Error('Chỉ hỗ trợ tệp JSON hoặc ZIP.');
    }
    progress(1);
    if (!await confirmPlan(plan)) { notice('Đã hủy.'); return; }
    progress();
    notice('Đang ghi dữ liệu…');
    await db.putMany(plan.rows, {replaceApps: [...plan.apps], assets: [...plan.assets.values()],
      replaceAssets: plan.replaceAssets});
    progress(1);
    notice((legacy ? 'Đã nhập ' : 'Đã khôi phục ') + plan.rows.length + ' bản ghi và ' + plan.assets.size + ' ảnh/tệp.');
  }

  async function prepareBackup(withAssets) {
    prepared = null;
    el('download-backup').hidden = true;
    notice('Đang tạo bản sao lưu…');
    progress();
    const {docs, assets, by} = await db.backupData(withAssets);
    const data = {kt: Object.create(null), nk: Object.create(null)};
    for (const row of docs) (data[row.app][row.col] ||= []).push({...row.data, id: row.id});
    const exportedAt = new Date().toISOString();
    const json = JSON.stringify({app: 'van-hanh-gg', v: 1, exportedAt, by: by ?? null, data});
    const date = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Ho_Chi_Minh'}).format(new Date(exportedAt));
    const basename = 'van-hanh-gg-sao-luu-' + date;
    if (withAssets) {
      const JSZip = await loadZip();
      const zip = new JSZip();
      const index = [];
      zip.file('du-lieu.json', json);
      for (const {id, blob, type, size} of assets) {
        const src = 'anh/' + id;
        index.push({id, src, type, size});
        zip.file(src, new Uint8Array(await blob.arrayBuffer()));
      }
      zip.file('danh-sach.json', JSON.stringify(index));
      prepared = {filename: basename + '.zip', data: await zip.generateAsync({type: 'blob'},
        ({percent}) => progress(percent / 100))};
    } else {
      prepared = {filename: basename + '.json', data: new Blob([json], {type: 'application/json'})};
    }
    el('download-backup').hidden = false;
    notice('Bản sao lưu đã sẵn sàng. Bấm “Lưu tệp sao lưu”.');
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    const buttons = [...document.querySelectorAll('main section button')];
    buttons.forEach(button => { button.disabled = true; });
    try { await action(); }
    catch (error) {
      notice(error.code === 'declined' ? 'Đã hủy lưu tệp.' : 'Thao tác lỗi. ' + error.message);
    } finally {
      busy = false;
      buttons.forEach(button => { button.disabled = false; });
      el('progress').hidden = true;
    }
    refresh().catch(console.warn);
  }

  for (const [button, input, legacy] of [
    ['import-button', 'import-files', true], ['restore-button', 'restore-file', false]
  ]) {
    el(button).onclick = () => el(input).click();
    el(input).onchange = event => {
      const files = Array.from(event.target.files);
      event.target.value = '';
      if (files.length) run(() => importFiles(files, legacy));
    };
  }
  el('goi-button').onclick = () => el('goi-input').click();
  el('goi-input').onchange = event => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (files.length) run(() => window.GoiNhatKy.importFiles(files, {
      loadZip, notice, progress,
      confirm(name, note, summary, rows) {
        const dialog = el('goi-confirm');
        el('goi-preview').textContent = [name, note, summary, ...rows].filter(Boolean).join('\n');
        dialog.returnValue = 'cancel';
        dialog.showModal();
        return new Promise(resolve => dialog.addEventListener('close',
          () => resolve(dialog.returnValue === 'apply'), {once: true}));
      }
    }));
  };
  el('goi-status').onclick = () => run(async () => {
    el('goi-text').value = await window.GoiNhatKy.statusText();
    el('goi-copy-result').textContent = '';
    el('goi-copy-dialog').showModal();
  });
  el('goi-copy').onclick = async () => {
    const field = el('goi-text');
    const result = el('goi-copy-result');
    try {
      await navigator.clipboard.writeText(field.value);
      result.textContent = 'Đã sao chép. Anh có thể dán vào Claude.';
    } catch {
      field.focus();
      field.select();
      field.setSelectionRange(0, field.value.length);
      result.textContent = 'Hãy chọn Sao chép trong menu của thiết bị.';
    }
  };
  el('backup-json').onclick = () => run(() => prepareBackup(false));
  el('backup-zip').onclick = () => run(() => prepareBackup(true));
  el('download-backup').onclick = () => run(async () => {
    const downloads = await window.claude.use('downloads');
    await downloads.save(prepared);
    await db.meta.set('sao-luu-cuoi', new Date().toISOString());
    prepared = null;
    el('download-backup').hidden = true;
    notice('Đã gửi tệp sao lưu.');
  });
  el('persist').onclick = () => run(async () => {
    notice(await db.persist() ? 'Đã cấp lưu trữ lâu dài.' : 'Trình duyệt chưa cấp lưu trữ lâu dài.');
  });
  el('identity').onsubmit = event => {
    event.preventDefault();
    const name = el('short-name').value.trim();
    if (!name) { notice('Hãy nhập tên ngắn.'); return; }
    run(async () => {
      await db.meta.set('toi-la-ai', {name, device: el('device').value});
      notice('Đã lưu thông tin máy này.');
    });
  };
  db.meta.get('toi-la-ai').then(who => {
    el('short-name').value = who?.name ?? '';
    el('device').value = who?.device ?? 'A';
  }).catch(error => notice(error.message));
  const update = () => refresh().catch(error => notice(error.message));
  db.events.addEventListener('change', update);
  window.addEventListener('pageshow', update);
  update();
})();
