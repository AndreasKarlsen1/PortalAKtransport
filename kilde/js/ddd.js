/* DDD-leser: førerkort (gen1/gen2) og kjøretøyenhet (gen1/gen2/gen2v2).
 * All tid internt er hele minutter siden 1970-01-01 00:00 UTC.
 * Digitale signaturer blir IKKE kontrollert.
 */
(function (root) {
  'use strict';
  const DAY = 1440;
  const TYPES = ['R', 'A', 'W', 'D']; // hvile/pause, tilgjengelighet, annet arbeid, kjøring

  class Reader {
    constructor(bytes, pos = 0, end = bytes.length) {
      this.b = bytes; this.p = pos; this.end = end;
    }
    need(n) { if (this.p + n > this.end) throw new Error('Uventet slutt på data ved byte ' + this.p); }
    skip(n) { this.need(n); this.p += n; return this; }
    u8() { this.need(1); return this.b[this.p++]; }
    u16() { return this.u8() * 256 + this.u8(); }
    u24() { return this.u16() * 256 + this.u8(); }
    u32() { return this.u16() * 65536 + this.u16(); }
    sub(n) { this.need(n); const r = new Reader(this.b, this.p, this.p + n); this.p += n; return r; }
    left() { return this.end - this.p; }
    ascii(n) {
      this.need(n);
      let s = '';
      for (let i = 0; i < n; i++) { const c = this.b[this.p + i]; if (c >= 32 && c < 255) s += String.fromCharCode(c); }
      this.p += n;
      return s.trim();
    }
    /* Tekst der første byte angir ISO 8859-tegnsett. */
    text(n) {
      this.need(n);
      const cp = this.b[this.p];
      const raw = this.b.slice(this.p + 1, this.p + n).filter(c => c >= 32 && c !== 255);
      this.p += n;
      let dec;
      try { dec = new TextDecoder('iso-8859-' + (cp >= 1 && cp <= 16 ? cp : 1)); } catch (e) { dec = new TextDecoder('iso-8859-1'); }
      return dec.decode(raw).trim();
    }
    time() { // sekunder -> minutter; null når feltet er tomt
      const t = this.u32();
      return t === 0 || t === 0xFFFFFFFF ? null : Math.floor(t / 60);
    }
    bcdDate() {
      const h = [this.u8(), this.u8(), this.u8(), this.u8()].map(x => x.toString(16).padStart(2, '0'));
      const s = h[0] + h[1] + '-' + h[2] + '-' + h[3];
      return /^(19|20)\d\d-\d\d-\d\d$/.test(s) ? s : null;
    }
    odo() { const o = this.u24(); return o === 0xFFFFFF ? null : o; }
    reg() { const nation = this.u8(); return { nation, number: this.text(14) }; }
    fullCard(withGen) {
      const c = { type: this.u8(), nation: this.u8(), number: this.ascii(16) };
      if (withGen) c.gen = this.u8();
      return c;
    }
  }

  function decodeChange(v) {
    return {
      co: !!(v & 0x8000), c: !!(v & 0x4000), out: !!(v & 0x2000),
      t: TYPES[(v >> 11) & 3], m: v & 0x7FF
    };
  }

  /* ---------- Førerkort ---------- */

  function parseCard(bytes) {
    const ef = {}, warnings = [];
    const r = new Reader(bytes);
    while (r.left() >= 5) {
      const fid = r.u16(), app = r.u8(), len = r.u16();
      if (fid === 0 && len === 0) break;
      if (app > 3 && app !== 0x10) { warnings.push('Ukjent blokk ved byte ' + (r.p - 5) + '; resten av filen er ikke lest.'); break; }
      if (len > r.left()) { warnings.push('Filen er avkortet i blokk ' + fid.toString(16).padStart(4, '0') + '.'); break; }
      const body = r.sub(len);
      if (app === 0 || app === 2) ef[fid.toString(16).padStart(4, '0') + (app ? 'g2' : 'g1')] = body;
    }
    const get = (id, g) => { const x = ef[id + g]; return x ? new Reader(x.b, x.p, x.end) : null; };
    if (!get('0520', 'g1') && !get('0520', 'g2') && !get('0504', 'g1') && !get('0504', 'g2')) {
      throw new Error('Fant ikke førerkortdata i filen.');
    }

    const safe = (name, fn, dflt) => {
      try { return fn(); } catch (e) { warnings.push(name + ': ' + e.message); return dflt; }
    };

    const app = safe('Kortapplikasjon', () => { const x = get('0501', 'g1') || get('0501', 'g2'); return x ? x.u8() : 1; }, 1);
    if (app !== 1) {
      const n = { 2: 'verkstedkort', 3: 'kontrollkort', 4: 'bedriftskort' }[app] || 'korttype ' + app;
      warnings.push('Dette er ikke et førerkort (' + n + ').');
    }

    const driver = safe('Identifikasjon', () => {
      const x = get('0520', 'g1') || get('0520', 'g2');
      if (!x) return {};
      const d = { nation: x.u8(), cardNumber: x.ascii(16), authority: x.text(36) };
      d.issued = x.time(); d.validFrom = x.time(); d.expires = x.time();
      d.surname = x.text(36); d.firstNames = x.text(36); d.birth = x.bcdDate();
      return d;
    }, {});

    // Samme dag kan ligge i både gen1- og gen2-delen; behold den mest fullstendige.
    const days = new Map();
    let newest = null;
    for (const g of ['g1', 'g2']) {
      const x = get('0504', g);
      if (!x) continue;
      const recs = safe('Aktivitetsdata ' + g, () => parseDailyRecords(x, warnings), []);
      for (const d of recs) {
        const old = days.get(d.day);
        if (!old || d.changes.length > old.changes.length) days.set(d.day, d);
        if (newest === null || d.day > newest) newest = d.day;
      }
    }

    const dayList = [];
    for (const d of days.values()) dayList.push(cardDaySegments(d, d.day === newest));
    dayList.sort((a, b) => a.day - b.day);

    const vehicles = both(get, '0505', (x, g2) => {
      x.skip(2);
      const out = [], size = g2 ? 48 : 31;
      while (x.left() >= size) {
        const y = x.sub(size);
        const v = { odoBegin: y.odo(), odoEnd: y.odo(), first: y.time(), last: y.time(), reg: y.reg() };
        if (g2) { y.skip(2); v.vin = y.ascii(17); }
        if (v.first && v.reg.number) out.push(v);
      }
      return out;
    }, v => v.first + v.reg.number, safe, 'Kjøretøy');

    const places = both(get, '0506', (x, g2) => {
      x.skip(g2 ? 2 : 1);
      const out = [], size = g2 ? 21 : 10;
      while (x.left() >= size) {
        const y = x.sub(size);
        const p = { time: y.time(), type: y.u8(), country: y.u8(), region: y.u8(), odo: y.odo() };
        if (p.time) out.push(p);
      }
      return out;
    }, p => p.time + '/' + p.type, safe, 'Steder');

    const conditions = both(get, '0522', (x, g2) => {
      if (g2) x.skip(2);
      const out = [];
      while (x.left() >= 5) { const c = { time: x.time(), type: x.u8() }; if (c.time && c.type >= 1 && c.type <= 4) out.push(c); }
      return out;
    }, c => c.time + '/' + c.type, safe, 'Spesielle forhold');

    const events = [];
    for (const [id, kind] of [['0502', 'Hendelse'], ['0503', 'Feil']]) {
      events.push(...both(get, id, x => {
        const out = [];
        while (x.left() >= 24) {
          const e = { kind, code: x.u8(), begin: x.time(), end: x.time(), reg: x.reg() };
          if (e.begin) out.push(e);
        }
        return out;
      }, e => e.code + '/' + e.begin, safe, kind));
    }

    return { kind: 'card', warnings, drivers: [{ ...driver, days: dayList, vehicles, places, conditions, events }] };
  }

  /* Slår sammen gen1- og gen2-utgaven av samme liste. */
  function both(get, id, fn, key, safe, name) {
    const m = new Map();
    for (const g of ['g1', 'g2']) {
      const x = get(id, g);
      if (!x) continue;
      for (const v of safe(name, () => fn(x, g === 'g2'), [])) m.set(key(v), { ...(m.get(key(v)) || {}), ...v });
    }
    return [...m.values()].sort((a, b) => (a.time || a.first || a.begin) - (b.time || b.first || b.begin));
  }

  /* Ringbuffer: følger «forrige lengde» bakover fra nyeste post. */
  function parseDailyRecords(x, warnings) {
    x.skip(2);
    const newest = x.u16();
    const buf = x.b.slice(x.p, x.end), n = buf.length, out = [];
    if (!n) return out;
    const at = i => buf[((i % n) + n) % n];
    const w = i => at(i) * 256 + at(i + 1);
    let pos = newest, used = 0, prevDay = Infinity;
    while (true) {
      const prevLen = w(pos), len = w(pos + 2);
      if (len < 12 || len % 2 || used + len > n) {
        if (used + len <= n && len !== 0) warnings.push('Ugyldig dagspost på kortet; eldre dager er ikke lest.');
        break;
      }
      const secs = w(pos + 4) * 65536 + w(pos + 6);
      const day = Math.floor(secs / 60);
      if (secs % 86400 || secs === 0 || day >= prevDay) {
        warnings.push('Uventet dato i dagspost; eldre dager er ikke lest.');
        break;
      }
      const changes = [];
      for (let k = 12; k < len; k += 2) changes.push(decodeChange(w(pos + k)));
      out.push({ day, distance: w(pos + 10), changes });
      used += len; prevDay = day;
      if (!prevLen) break;
      pos = (((pos - prevLen) % n) + n) % n;
    }
    return out;
  }

  function cardDaySegments(d, isNewest) {
    const segs = [], ch = d.changes.filter(c => c.m < DAY).sort((a, b) => a.m - b.m);
    for (let i = 0; i < ch.length; i++) {
      // Siste aktivitet på nyeste dag har ukjent slutt (kortet ble lest av) og tas ikke med.
      if (i === ch.length - 1 && isNewest) break;
      const s = d.day + ch[i].m, e = d.day + (i + 1 < ch.length ? ch[i + 1].m : DAY);
      if (e <= s) continue;
      const c = ch[i];
      if (c.out) segs.push({ s, e, t: c.c ? c.t : 'U', manual: c.c, co: false, crew: false });
      else segs.push({ s, e, t: c.t, manual: false, co: c.co, crew: c.c });
    }
    return { day: d.day, distance: d.distance, segs, source: 'kort' };
  }

  /* ---------- Kjøretøyenhet ---------- */

  function parseVu(bytes) {
    const warnings = [], days = [], r = new Reader(bytes);
    const info = {};
    while (r.left() >= 2) {
      const start = r.p, sid = r.u8(), trep = r.u8();
      if (sid !== 0x76) {
        const next = findNextActivity(bytes, start);
        warnings.push('Uventet innhold ved byte ' + start + (next < 0 ? '; resten av filen er ikke lest.' : '; hoppet til neste dag. Data kan mangle.'));
        if (next < 0) break;
        r.p = next; continue;
      }
      try {
        if (trep === 0x00) r.skip(2);
        else if (trep === 0x01) overviewG1(r, info);
        else if (trep === 0x02) days.push(activitiesG1(r));
        else if (trep === 0x03) { r.skip(r.u8() * 82); r.skip(r.u8() * 83); r.skip(9); r.skip(r.u8() * 31); r.skip(r.u8() * 98); r.skip(128); }
        else if (trep === 0x04) r.skip(r.u16() * 64 + 128);
        else if (trep === 0x05) { r.skip(136); r.skip(r.u8() * 167); r.skip(128); }
        else if (trep === 0x21 || trep === 0x31) overviewG2(readArrays(r), info);
        else if (trep === 0x22 || trep === 0x32) days.push(activitiesG2(readArrays(r)));
        else if ([0x23, 0x24, 0x25, 0x33, 0x35].includes(trep)) readArrays(r);
        else throw new Error('Ukjent datadel 0x' + trep.toString(16));
      } catch (e) {
        const next = findNextActivity(bytes, start + 2);
        warnings.push('Datadel 0x' + trep.toString(16).padStart(2, '0') + ' ved byte ' + start + ': ' + e.message +
          (next < 0 ? '. Resten av filen er ikke lest.' : '. Hoppet til neste dag. Data kan mangle.'));
        if (next < 0) break;
        r.p = next;
      }
    }
    if (!days.length && !info.reg) throw new Error('Fant ingen lesbare data i kjøretøyfilen.');
    if (!days.length) warnings.push('Filen inneholder ingen aktivitetsdata.');
    return { kind: 'vu', warnings, vehicle: info, drivers: vuDrivers(days, info) };
  }

  function findNextActivity(b, from) {
    for (let i = from; i + 12 < b.length; i++) {
      if (b[i] !== 0x76) continue;
      let o;
      if (b[i + 1] === 0x02) o = i + 2;
      else if ((b[i + 1] === 0x22 || b[i + 1] === 0x32) && b[i + 3] === 0 && b[i + 4] === 4 && b[i + 5] === 0 && b[i + 6] === 1) o = i + 7;
      else continue;
      const t = new Reader(b, o).u32();
      if (t % 86400 === 0 && t > 1104537600 && t < 2524608000) return i;
    }
    return -1;
  }

  function overviewG1(r, info) {
    r.skip(388);
    info.vin = r.ascii(17); info.reg = r.reg(); info.now = r.time();
    r.skip(8 + 1 + 58);
    r.skip(r.u8() * 98); r.skip(r.u8() * 31); r.skip(128);
  }

  function activitiesG1(r) {
    const d = { day: r.time(), odo: r.odo(), iw: [], changes: [], conditions: [], places: [] };
    if (d.day === null || d.day % DAY) throw new Error('Ugyldig dato');
    for (let n = r.u16(); n > 0; n--) d.iw.push(iwRecord(r.sub(129), false));
    for (let n = r.u16(); n > 0; n--) d.changes.push(decodeChange(r.u16()));
    for (let n = r.u8(); n > 0; n--) d.places.push(placeRecord(r.sub(28), false));
    for (let n = r.u16(); n > 0; n--) d.conditions.push({ time: r.time(), type: r.u8() });
    r.skip(128);
    return d;
  }

  /* Gen2: rekke av poster med typekode, avsluttet av signatur (0x08). */
  function readArrays(r) {
    const arr = [];
    while (r.left() >= 5) {
      const type = r.u8(), size = r.u16(), count = r.u16();
      const recs = [];
      for (let i = 0; i < count; i++) recs.push(r.sub(size));
      arr.push({ type, size, recs });
      if (type === 0x08) return arr;
    }
    throw new Error('Mangler avsluttende signatur');
  }

  function overviewG2(a, info) {
    // Rekkefølge: 2 sertifikater, VIN, registreringsnummer, klokkeslett ...
    if (a[2] && a[2].recs[0]) info.vin = a[2].recs[0].ascii(17);
    if (a[3] && a[3].recs[0]) info.reg = a[3].size >= 15 ? a[3].recs[0].reg() : { nation: 0, number: a[3].recs[0].text(a[3].size) };
    if (a[4] && a[4].recs[0]) info.now = a[4].recs[0].time();
  }

  function activitiesG2(a) {
    if (a.length < 8 || !a[0].recs[0]) throw new Error('Ufullstendig dagsblokk');
    const d = { day: a[0].recs[0].time(), odo: null, iw: [], changes: [], conditions: [], places: [] };
    if (d.day === null || d.day % DAY) throw new Error('Ugyldig dato');
    if (a[1].recs[0]) d.odo = a[1].recs[0].odo();
    if (a[2].recs.length && a[2].size < 131) throw new Error('Uventet størrelse på kortpost');
    d.iw = a[2].recs.map(x => iwRecord(x, true));
    d.changes = a[3].recs.map(x => decodeChange(x.u16()));
    d.places = a[4].recs.map(x => placeRecord(x, true));
    d.conditions = a[6].recs.map(x => ({ time: x.time(), type: x.u8() }));
    return d;
  }

  function iwRecord(x, g2) {
    const w = { surname: x.text(36), firstNames: x.text(36), card: x.fullCard(g2), expires: x.time(), inserted: x.time(), odoIn: x.odo() };
    w.slot = x.u8(); w.withdrawn = x.time(); w.odoOut = x.odo();
    return w;
  }

  function placeRecord(x, g2) {
    return { card: x.fullCard(g2), time: x.time(), type: x.u8(), country: x.u8(), region: x.u8(), odo: x.odo() };
  }

  /* Fordeler aktivitetene i hvert kortspor på føreren som hadde kortet i. */
  function vuDrivers(days, info) {
    const map = new Map();
    const newest = Math.max(...days.map(d => d.day));
    for (const d of days) {
      let dayEnd = d.day + DAY;
      if (info.now && info.now < dayEnd) dayEnd = Math.max(d.day, info.now);
      for (const w of d.iw) {
        if (w.card.type !== 1 || !w.card.number || !w.inserted) continue;
        const key = driverKey({ nation: w.card.nation, cardNumber: w.card.number });
        if (!map.has(key)) {
          map.set(key, { nation: w.card.nation, cardNumber: w.card.number, surname: w.surname, firstNames: w.firstNames,
            expires: w.expires, days: new Map(), vehicles: [], places: [], conditions: [], events: [] });
        }
        const drv = map.get(key);
        const from = Math.max(d.day, w.inserted), to = Math.min(dayEnd, w.withdrawn || dayEnd);
        const co = w.slot === 1;
        const ch = d.changes.filter(c => c.co === co && c.m < DAY).sort((a, b) => a.m - b.m);
        if (!drv.days.has(d.day)) drv.days.set(d.day, { day: d.day, distance: null, segs: [], source: 'kjøretøy' });
        const segs = drv.days.get(d.day).segs;
        ch.forEach((c, i) => {
          const s = Math.max(from, d.day + c.m);
          const e = Math.min(to, d.day + (i + 1 < ch.length ? ch[i + 1].m : DAY));
          const openEnd = d.day === newest && !info.now && i === ch.length - 1;
          if (e > s && !c.out && !openEnd) segs.push({ s, e, t: c.t, manual: false, co, crew: c.c });
        });
        const seen = drv.vehicles.find(v => v.first === w.inserted);
        const v = { first: w.inserted, last: w.withdrawn || to, odoBegin: w.odoIn, odoEnd: w.odoOut, reg: info.reg || { nation: 0, number: '?' }, vin: info.vin };
        if (seen) Object.assign(seen, v); else drv.vehicles.push(v);
        // Ferge/ute av virkeområdet gjelder kjøretøyet og dermed føreren som satt i.
        for (const c of d.conditions) {
          if (c.time && c.time >= from && c.time <= to && !drv.conditions.some(k => k.time === c.time && k.type === c.type)) drv.conditions.push(c);
        }
        for (const p of d.places) {
          if (p.time && driverKey({ nation: p.card.nation, cardNumber: p.card.number }) === key &&
            !drv.places.some(k => k.time === p.time && k.type === p.type)) drv.places.push(p);
        }
      }
    }
    return [...map.values()].map(d => ({ ...d, days: [...d.days.values()].sort((a, b) => a.day - b.day) }));
  }

  /* ---------- Felles ---------- */

  // De 14 første tegnene er føreren; de to siste endres ved nytt kort.
  function driverKey(d) { return (d.nation || 0) + ':' + (d.cardNumber || '').slice(0, 14); }

  function parse(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    if (bytes.length < 10) throw new Error('Filen er tom eller for kort.');
    return bytes[0] === 0x76 ? parseVu(bytes) : parseCard(bytes);
  }

  const known = segs => segs.reduce((n, x) => n + (x.t === 'U' ? 0 : x.e - x.s), 0);

  /* Legger data fra en fil inn i en felles førerliste (Map). */
  function mergeInto(drivers, parsed) {
    for (const d of parsed.drivers) {
      const key = driverKey(d);
      let t = drivers.get(key);
      if (!t) { t = { key, days: new Map(), vehicles: [], places: [], conditions: [], events: [] }; drivers.set(key, t); }
      if (parsed.kind === 'card' || !t.surname) {
        for (const f of ['nation', 'cardNumber', 'surname', 'firstNames', 'birth', 'expires', 'authority']) if (d[f]) t[f] = d[f];
      }
      for (const day of d.days) {
        const list = t.days.get(day.day) || [];
        list.push(day); t.days.set(day.day, list);
      }
      const add = (f, k) => { for (const v of d[f]) if (!t[f].some(o => k(o) === k(v))) t[f].push(v); };
      add('vehicles', v => v.first + v.reg.number.replace(/\s/g, ''));
      add('places', p => p.time + '/' + p.type);
      add('conditions', c => c.time + '/' + c.type);
      add('events', e => e.kind + e.code + '/' + e.begin);
      t.vehicles.sort((a, b) => a.first - b.first);
      t.places.sort((a, b) => a.time - b.time);
      t.conditions.sort((a, b) => a.time - b.time);
    }
    return drivers;
  }

  /* Lager én sammenhengende tidslinje. Kortdata går foran; kjøretøydata fyller
     bare hull. Alt som fortsatt mangler, blir 'U' (ukjent). */
  function timeline(driver) {
    const all = [];
    for (const [day, list] of [...driver.days].sort((a, b) => a[0] - b[0])) {
      const cards = list.filter(d => d.source === 'kort').sort((a, b) => known(b.segs) - known(a.segs));
      const vus = list.filter(d => d.source !== 'kort');
      let segs = cards.length ? cards[0].segs.map(s => ({ ...s })) : [];
      for (const v of vus) segs = fill(segs, v.segs);
      all.push(...segs);
    }
    all.sort((a, b) => a.s - b.s);
    const out = [];
    for (const s of all) {
      const last = out[out.length - 1];
      if (last && s.s > last.e) out.push({ s: last.e, e: s.s, t: 'U', manual: false, co: false, crew: false });
      const p = out[out.length - 1];
      if (p && p.t === s.t && p.manual === s.manual && p.co === s.co && p.crew === s.crew) p.e = Math.max(p.e, s.e);
      else out.push({ ...s });
    }
    while (out.length && out[out.length - 1].t === 'U') out.pop();
    return out;
  }

  function fill(base, extra) {
    const knownSegs = base.filter(s => s.t !== 'U');
    const added = [];
    for (const x of extra) {
      let parts = [{ ...x }];
      for (const k of knownSegs) {
        parts = parts.flatMap(p => {
          if (k.e <= p.s || k.s >= p.e) return [p];
          const r = [];
          if (k.s > p.s) r.push({ ...p, e: k.s });
          if (k.e < p.e) r.push({ ...p, s: k.e });
          return r;
        });
      }
      added.push(...parts);
      knownSegs.push(...parts);
    }
    return [...base.filter(s => s.t !== 'U'), ...added].sort((a, b) => a.s - b.s);
  }

  root.DDD = { parse, mergeInto, timeline, driverKey, DAY };
})(typeof window !== 'undefined' ? window : globalThis);
