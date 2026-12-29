/* Lager syntetiske kortfiler i DDD-format, til demo og tester. Usignert og uten ekte data. */
(function (root) {
  'use strict';
  const DAY = 1440;
  const CODE = { R: 0, A: 1, W: 2, D: 3 };

  class Writer {
    constructor() { this.a = []; }
    u8(v) { this.a.push(v & 255); return this; }
    u16(v) { return this.u8(v >> 8).u8(v); }
    u24(v) { return this.u8(v >> 16).u16(v); }
    u32(v) { return this.u16(Math.floor(v / 65536)).u16(v % 65536); }
    time(min) { return this.u32(min ? min * 60 : 0); }
    ascii(s, n) { for (let i = 0; i < n; i++) this.u8(i < s.length ? s.charCodeAt(i) : 32); return this; }
    text(s, n) { return this.u8(1).ascii(s, n - 1); }
    fill(n, v = 0) { for (let i = 0; i < n; i++) this.u8(v); return this; }
    raw(b) { for (const x of b) this.u8(x); return this; }
    bytes() { return new Uint8Array(this.a); }
  }

  const change = c => (c.co ? 0x8000 : 0) | (c.t === 'U' ? 0x2000 : (c.manual ? 0x6000 : 0) | (c.crew ? 0x4000 : 0)) |
    ((CODE[c.t] || 0) << 11) | c.m;

  /* log: [{at, t, crew, co, manual}] stigende. Gir én liste endringer per døgn. */
  function daily(log) {
    const days = new Map();
    const first = Math.floor(log[0].at / DAY), last = Math.floor(log[log.length - 1].at / DAY);
    let state = { t: 'U' }, i = 0;
    for (let d = first; d <= last; d++) {
      const list = [{ ...state, m: 0 }];
      while (i < log.length && log[i].at < (d + 1) * DAY) {
        const c = { ...log[i], m: log[i].at - d * DAY };
        if (c.m === 0) list[0] = c; else list.push(c);
        state = log[i++];
      }
      days.set(d * DAY, list);
    }
    return days;
  }

  /* offset: startposisjon i ringbufferen, for å kunne teste rundgang. */
  function cardFile(log, o = {}) {
    const w = new Writer();
    const ef = (fid, body) => { w.u16(fid).u8(0).u16(body.a.length).raw(body.a); w.u16(fid).u8(1).u16(128).fill(128); };
    ef(0x0501, new Writer().u8(1).u16(0).u8(6).u8(6).u16(13776).u16(200).u8(112));
    ef(0x0520, new Writer().u8(0x25).ascii(o.card || 'DEMO000000000100', 16).text('Demo', 36).time(o.issued || 29000000).time(29000000).time(31600000)
      .text(o.surname || 'Demosen', 36).text(o.first || 'Kari', 36).raw([0x19, 0x85, 0x05, 0x17]).ascii('no', 2));

    const size = o.size || 13776, buf = new Uint8Array(size);
    let pos = o.offset || 0, prev = 0, newest = pos, n = 0;
    for (const [day, list] of daily(log)) {
      const r = new Writer().u16(prev).u16(12 + 2 * list.length).time(day).u16(n++).u16(o.km || 480);
      list.forEach(c => r.u16(change(c)));
      newest = pos;
      r.a.forEach((b, k) => { buf[(pos + k) % size] = b; });
      pos = (pos + r.a.length) % size; prev = r.a.length;
    }
    ef(0x0504, new Writer().u16(o.offset || 0).u16(newest).raw(buf));

    const v = new Writer().u16(0);
    (o.vehicles || []).forEach(x => v.u24(x.a).u24(x.b).time(x.first).time(x.last).u8(0x25).text(x.reg, 14).u16(0));
    ef(0x0505, v);
    const p = new Writer().u8(0);
    (o.places || []).forEach(x => p.time(x.time).u8(x.type).u8(0x25).u8(0).u24(x.odo || 0));
    ef(0x0506, p);
    const e = new Writer();
    (o.events || []).forEach(x => e.u8(x.code).time(x.begin).time(x.end).u8(0x25).text(x.reg, 14));
    ef(0x0502, e);
    const c = new Writer();
    (o.conditions || []).forEach(x => c.time(x.time).u8(x.type));
    ef(0x0522, c.fill(280 - c.a.length));
    return w.bytes();
  }

  /* Bygger logg av skift: {start, plan: [[type, minutter], ...]}; kortet tas ut mellom skiftene. */
  function shifts(list) {
    const log = [];
    for (const s of list) {
      let t = s.start;
      for (const [type, len, extra] of s.plan) { log.push({ at: t, t: type, ...(extra || {}) }); t += len; }
      log.push({ at: t, t: 'U' });
    }
    return log;
  }

  function demoFile() {
    const base = Date.UTC(2026, 9, 5) / 60000; // mandag 5. oktober 2026
    const normal = [['W', 25], ['D', 130], ['W', 35], ['D', 125], ['R', 45], ['D', 140], ['R', 20], ['D', 100], ['W', 30]];
    const long = [['W', 15], ['D', 255], ['R', 45], ['D', 240], ['R', 45], ['D', 95], ['W', 20]];
    const noBreak = [['W', 20], ['D', 180], ['R', 20], ['D', 145], ['W', 25], ['R', 45], ['D', 120], ['W', 20]];
    const split = [['W', 20], ['D', 140], ['R', 15], ['D', 125], ['R', 30], ['D', 180], ['W', 40]];
    const late = [['W', 30], ['D', 200], ['R', 45], ['D', 180], ['A', 210], ['R', 30], ['D', 130], ['W', 60]];
    const tooLong = [['W', 15], ['D', 265], ['R', 45], ['D', 265], ['R', 45], ['D', 110], ['W', 15]];
    const at = (d, h, plan) => ({ start: base + d * DAY + h * 60, plan });
    const list = [
      at(0, 4, normal), at(1, 4, long), at(2, 5, split), at(3, 4, late), at(4, 4.5, normal),
      at(7, 4, normal), at(8, 4, noBreak), at(9, 4, late), at(10, 4, tooLong), at(11, 5, split), at(12, 5, [['W', 30], ['D', 200], ['W', 40]]),
      at(14, 3, normal), at(15, 4, late), at(16, 1.5, split), at(17, 3, long), at(18, 4, normal),
      at(21, 5, normal), at(22, 5, split), at(23, 5, long), at(24, 5, normal), at(25, 5, split), at(28, 5, normal)
    ];
    let odo = 214300;
    const vehicles = list.map((s, i) => {
      const len = s.plan.reduce((n, x) => n + x[1], 0), a = odo; odo += 480;
      return { a, b: odo, first: s.start, last: s.start + len, reg: i % 5 === 3 ? 'DE 20002' : 'DE 10001' };
    });
    const places = vehicles.flatMap(v => [{ time: v.first, type: 0, odo: v.a }, { time: v.last, type: 1, odo: v.b }]);
    return cardFile(shifts(list), { vehicles, places, offset: 13000, events: [{ code: 8, begin: base + 8 * DAY + 600, end: base + 8 * DAY + 604, reg: 'DE 10001' }] });
  }

  root.Demo = { Writer, change, daily, cardFile, shifts, demoFile };
})(typeof window !== 'undefined' ? window : globalThis);
