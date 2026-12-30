/* Legger DDD-filer i mapper på PC-en: førerkort etter førerens navn, bilfiler etter
 * registreringsnummer. Skriver aldri over, flytter eller sletter filer som ligger der. */
(function (root) {
  'use strict';
  const key = s => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const clean = s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  const title = s => s.toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

  /* Mappenavnet filen hører til, eller null når filen mangler navn eller nummer. */
  function folderFor(parsed) {
    if (parsed.kind === 'card') {
      const d = parsed.drivers[0] || {};
      return title(clean(`${d.firstNames || ''} ${d.surname || ''}`)) || null;
    }
    const n = clean(((parsed.vehicle && parsed.vehicle.reg && parsed.vehicle.reg.number) || '').toUpperCase());
    return key(n) ? n.replace(/^([A-ZÆØÅ]{2})\s*(\d{4,5})$/, '$1 $2') : null;
  }

  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  /* Svarer { folder, added }. added er false når samme innhold ligger der fra før. */
  async function save(dir, folder, name, bytes) {
    if (key(dir.name || '') === key(folder)) throw new Error(`Du har valgt mappen «${dir.name}». Velg mappen som inneholder alle fører- og bilmappene.`);
    let sub = null;
    for await (const h of dir.values()) if (h.kind === 'directory' && key(h.name) === key(folder) && (!sub || h.name === folder)) sub = h;
    if (!sub) sub = await dir.getDirectoryHandle(folder, { create: true });
    const taken = new Set();
    for await (const h of sub.values()) {
      taken.add(h.name.toLowerCase());
      if (h.kind !== 'file') continue;
      const f = await h.getFile();
      if (f.size === bytes.length && same(new Uint8Array(await f.arrayBuffer()), bytes)) return { folder: sub.name, added: false };
    }
    const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    let free = name;
    for (let i = 2; taken.has(free.toLowerCase()); i++) free = `${stem} (${i})${ext}`;
    const file = await sub.getFileHandle(free, { create: true });
    try {
      const w = await file.createWritable();
      await w.write(bytes); await w.close();
      if ((await file.getFile()).size !== bytes.length) throw new Error('Filen ble ikke lagret riktig.');
    } catch (e) { await sub.removeEntry(free).catch(() => {}); throw e; } // bare filen vi nettopp laget
    return { folder: sub.name, added: true };
  }

  /* Hovedmappen har undermapper. Ligger det DDD-filer rett i den og ingen mapper, er det en fører- eller bilmappe. */
  async function isSingle(dir) {
    let files = 0;
    for await (const h of dir.values()) { if (h.kind === 'directory') return false; if (/\.(ddd|tgd|c1b|v1b|esm)$/i.test(h.name)) files++; }
    return files > 0;
  }

  /* Husker valgt mappe i nettleseren. */
  function store(mode, fn) {
    return new Promise((ok, fail) => {
      const open = indexedDB.open('ddd-mapper', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('valg');
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('valg', mode), q = fn(tx.objectStore('valg'));
        tx.oncomplete = () => { db.close(); ok(q.result); };
        tx.onerror = tx.onabort = () => { db.close(); fail(tx.error); };
      };
    });
  }
  const recall = () => store('readonly', s => s.get('mappe')).catch(() => null);
  const remember = dir => store('readwrite', s => s.put(dir, 'mappe')).catch(() => {});
  const forget = () => store('readwrite', s => s.delete('mappe')).catch(() => {});

  root.Mapper = { folderFor, save, isSingle, recall, remember, forget, supported: () => typeof root.showDirectoryPicker === 'function' };
})(typeof window !== 'undefined' ? window : globalThis);
