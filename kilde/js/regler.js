/* Regelmotor for forordning (EF) nr. 561/2006 med endringer i (EU) 2020/1054.
 * Tid er minutter siden 1970-01-01 UTC. Se LESMEG.md for tolkninger og avgrensninger.
 */
(function (root) {
  'use strict';
  const H = 60, DAY = 1440, WEEK = 7 * DAY;
  const LIMITS = {
    continuous: 4.5 * H, daily: 9 * H, dailyExt: 10 * H, extPerWeek: 2,
    weekly: 56 * H, fortnight: 90 * H,
    rest: 11 * H, restReduced: 9 * H, reducedMax: 3, splitFirst: 3 * H,
    weeklyRest: 45 * H, weeklyReduced: 24 * H, sixDays: 6 * DAY,
    home: 1 * H, homeLong: 2 * H, homeBreak: 30, homeDay: 15 * H, homeDayCrew: 21 * H
  };

  /* Alvorlighetsgrad etter overskridelse (steg i minutter, stigende). */
  function over(v, si, vsi, msi) { return msi && v >= msi ? 'MSI' : v >= vsi ? 'VSI' : v >= si ? 'SI' : 'MI'; }
  function under(v, mi, si) { return v >= mi ? 'MI' : v >= si ? 'SI' : 'VSI'; }

  /* ---- Norsk tid: UTC+1, sommertid siste søndag i mars til siste søndag i oktober kl. 01 UTC ---- */
  function lastSunday(y, m) {
    const d = new Date(Date.UTC(y, m + 1, 0));
    return (d.getTime() / 60000) - d.getUTCDay() * DAY + 60;
  }
  function offset(t, zone) {
    if (zone === 'UTC') return 0;
    const y = new Date(t * 60000).getUTCFullYear();
    return t >= lastSunday(y, 2) && t < lastSunday(y, 9) ? 120 : 60;
  }
  function toUtc(local, zone) {
    let t = local - offset(local, zone);
    return local - offset(t, zone);
  }
  function dayStart(t, zone) { return toUtc(Math.floor((t + offset(t, zone)) / DAY) * DAY, zone); }
  function weekStart(t, zone) {
    const d = Math.floor((t + offset(t, zone)) / DAY); // 1970-01-01 var torsdag
    return toUtc((d - ((d + 3) % 7)) * DAY, zone);
  }
  const nextWeek = (w, zone) => weekStart(w + WEEK + 12 * H, zone);

  /* ---- Forberedelse av tidslinjen ---- */
  function intervals(conditions, begin, end, dataEnd) {
    const out = []; let open = null;
    for (const c of conditions) {
      if (c.type === begin) { if (open === null) open = c.time; }
      else if (c.type === end && open !== null) { out.push([open, c.time]); open = null; }
    }
    // Uten registrert slutt: gjelder ut UTC-døgnet.
    if (open !== null) out.push([open, Math.min(dataEnd, (Math.floor(open / DAY) + 1) * DAY)]);
    return out;
  }

  function markOut(segs, outs) {
    let list = segs.map(s => ({ ...s }));
    for (const [a, b] of outs) {
      list = list.flatMap(s => {
        if (s.e <= a || s.s >= b) return [s];
        const r = [];
        if (s.s < a) r.push({ ...s, e: a });
        r.push({ ...s, s: Math.max(a, s.s), e: Math.min(b, s.e), ute: true });
        if (s.e > b) r.push({ ...s, s: b });
        return r;
      });
    }
    return list;
  }

  function analyze(segsIn, conditions, options) {
    const opt = Object.assign({ zone: 'Europe/Oslo', unknownAsRest: true, international: false, bus: false, homeward: false }, options);
    const result = { segs: [], periods: [], weeks: [], weeklyRests: [], violations: [], extensions: [], start: null, end: null };
    if (!segsIn.length) return result;
    const start = segsIn[0].s, end = segsIn[segsIn.length - 1].e;
    const cond = [...conditions].sort((a, b) => a.time - b.time);
    const segs = markOut(segsIn, intervals(cond, 1, 2, end));
    Object.assign(result, { segs, start, end });
    const add = v => { result.violations.push(v); return v; };

    const isDrive = s => s.t === 'D' && !s.ute;
    const isRest = s => s.t === 'R' || (s.t === 'U' && opt.unknownAsRest);
    // Medfører under kjøring: tilgjengelighet kan telle som pause (ikke hvile).
    const isBreak = s => isRest(s) || (s.t === 'A' && s.co && s.crew);
    const sum = (a, b, f) => {
      let n = 0;
      for (const s of segs) { if (s.s >= b) break; if (s.e > a && f(s)) n += Math.min(b, s.e) - Math.max(a, s.s); }
      return n;
    };
    const blocksOf = f => {
      const out = [];
      for (const s of segs) {
        if (!f(s)) continue;
        const l = out[out.length - 1];
        if (l && l.e === s.s) l.e = s.e; else out.push({ s: s.s, e: s.e });
      }
      return out;
    };

    const rests = mergeFerry(blocksOf(isRest).map(b => ({ ...b, cuts: [], rest: b.e - b.s })), cond);
    for (const b of rests) b.unknown = sum(b.s, b.e, s => s.t === 'U') > 0;

    continuousDriving();
    dailyPeriods();
    weekly();
    result.violations.sort((a, b) => a.from - b.from);
    result.rests = rests;
    return result;

    /* Art. 9: hvile på ferge/tog kan avbrytes inntil to ganger, til sammen høyst én time. */
    function mergeFerry(blocks, cond) {
      const ferries = cond.filter(c => c.type === 3).map(c => c.time);
      if (!ferries.length) return blocks;
      const out = [];
      for (let i = 0; i < blocks.length; i++) {
        let merged = null;
        for (let k = Math.min(2, blocks.length - 1 - i); k >= 1 && !merged; k--) {
          const part = blocks.slice(i, i + k + 1);
          const cuts = [];
          for (let j = 0; j < k; j++) cuts.push([part[j].e, part[j + 1].s]);
          const lost = cuts.reduce((n, c) => n + c[1] - c[0], 0);
          const s = part[0].s, e = part[k].e;
          if (lost <= 60 && e - s - lost >= LIMITS.rest && ferries.some(f => f >= s - 30 && f <= e)) {
            merged = { s, e, cuts, rest: e - s - lost, ferry: true }; i += k;
          }
        }
        out.push(merged || blocks[i]);
      }
      return out;
    }

    function restWithin(b, a, z) {
      const s = Math.max(b.s, a), e = Math.min(b.e, z);
      if (e <= s) return 0;
      return e - s - b.cuts.reduce((n, c) => n + Math.max(0, Math.min(e, c[1]) - Math.max(s, c[0])), 0);
    }

    /* ---- Art. 7: sammenhengende kjøring og pause ---- */
    function continuousDriving() {
      const breaks = blocksOf(isBreak);
      let acc = 0, from = null, exceeded = null, first = 0, i = 0;
      const close = to => {
        if (acc > LIMITS.continuous) {
          add({ rule: 'pause', art: 'Art. 7', sev: over(acc, 5 * H, 6 * H), from, to, at: exceeded, value: acc, limit: LIMITS.continuous,
            text: 'Kjørt uten tilstrekkelig pause (45 min, eller delt ' + (opt.bus ? 'i to deler på minst 15 min' : '15 + 30 min') + ')' });
        }
        acc = 0; from = null; exceeded = null; first = 0;
      };
      let lastDrive = start;
      for (const s of segs) {
        while (i < breaks.length && breaks[i].s < s.s) {
          const len = breaks[i].e - breaks[i].s;
          const done = len >= 45 || (first >= 15 && (opt.bus ? len >= 15 && first + len >= 45 : len >= 30));
          if (done) close(lastDrive);
          else if (len >= 15 && acc > 0) first = opt.bus ? Math.max(first, len) : len;
          i++;
        }
        if (isDrive(s)) {
          if (from === null) from = s.s;
          if (acc <= LIMITS.continuous && acc + s.e - s.s > LIMITS.continuous) exceeded = s.s + LIMITS.continuous - acc;
          acc += s.e - s.s; lastDrive = s.e;
        }
      }
      close(lastDrive);
    }

    /* ---- Art. 6 nr. 1 og art. 8 nr. 2, 4 og 5: daglig kjøring og døgnhvil ---- */
    function dailyPeriods() {
      // Hvile helt i starten er avkortet av dataene og antas å være en fullført hvile.
      let i = rests.findIndex(b => b.s === start || b.rest >= LIMITS.restReduced);
      if (i < 0) return;
      let reduced = 0;
      const extended = new Map();
      while (true) {
        const prev = rests[i], T0 = prev.e;
        if (prev.rest >= LIMITS.weeklyReduced) reduced = 0;
        if (T0 >= end) break;
        let r = findEnd(i + 1, T0, DAY), stop = r.block ? r.block.s : end;
        const crew = isCrew(T0, stop);
        const window = crew ? 30 * H : DAY;
        if (crew) { r = findEnd(i + 1, T0, window); stop = r.block ? r.block.s : end; }

        const p = { from: T0, to: stop, crew, drive: sum(T0, stop, isDrive), work: sum(T0, stop, s => s.t === 'W' || (s.t === 'D' && s.ute)),
          avail: sum(T0, stop, s => s.t === 'A'), restKind: null, rest: null, inWindow: null, open: !r.block };
        if (r.block) for (const c of r.block.cuts) p.drive += sum(c[0], c[1], isDrive);

        const evaluated = r.block ? r.block.e < end || r.best >= LIMITS.restReduced || T0 + window <= end : T0 + window <= end;
        if (r.block) p.rest = r.block.rest;
        if (evaluated) {
          p.inWindow = r.best;
          const isWeekly = r.block && r.block.rest >= LIMITS.weeklyReduced;
          const what = 'innen ' + window / H + ' timer etter forrige hvile';
          if (r.best >= LIMITS.rest) p.restKind = 'normal';
          else if (r.best >= LIMITS.restReduced && r.split && !crew) p.restKind = 'delt';
          else if (r.best >= LIMITS.restReduced && isWeekly) p.restKind = 'ukehvil';
          else if (r.best >= LIMITS.restReduced && reduced < LIMITS.reducedMax) { p.restKind = 'redusert'; reduced++; }
          else if (r.best >= LIMITS.restReduced) {
            p.restKind = 'for kort';
            add({ rule: 'døgnhvil', art: 'Art. 8 nr. 4', sev: under(r.best, 10 * H, 8.5 * H), from: T0, to: T0 + window, value: r.best, limit: LIMITS.rest,
              unsure: !!(r.block && r.block.unknown), text: 'Mer enn tre reduserte døgnhviler mellom to ukehviler; 11 timer var påkrevd' });
          } else {
            p.restKind = 'for kort';
            const full = !crew && !isWeekly && reduced >= LIMITS.reducedMax;
            add({ rule: 'døgnhvil', art: crew ? 'Art. 8 nr. 5' : 'Art. 8 nr. 2', from: T0, to: T0 + window, value: r.best,
              limit: full ? LIMITS.rest : LIMITS.restReduced, sev: full ? under(r.best, 10 * H, 8.5 * H) : under(r.best, 8 * H, 7 * H),
              unsure: !!(r.block && r.block.unknown),
              text: 'For kort døgnhvil ' + what + (crew ? ' (flermannsbetjening)' : '') });
          }
        }

        const wk = weekStart(T0, opt.zone), used = extended.get(wk) || 0;
        if (p.drive > LIMITS.daily) {
          const allowed = used < LIMITS.extPerWeek;
          extended.set(wk, used + 1);
          p.extended = true;
          if (!allowed) {
            add({ rule: 'daglig kjøretid', art: 'Art. 6 nr. 1', sev: over(p.drive, 10 * H, 11 * H, 13.5 * H), from: T0, to: stop, value: p.drive, limit: LIMITS.daily,
              text: 'Over 9 timer kjøring, og de to utvidelsene denne uken er allerede brukt' });
          } else if (p.drive > LIMITS.dailyExt) {
            add({ rule: 'daglig kjøretid', art: 'Art. 6 nr. 1', sev: over(p.drive, 11 * H, 12 * H, 15 * H), from: T0, to: stop, value: p.drive, limit: LIMITS.dailyExt,
              text: 'Daglig kjøretid over 10 timer' });
          }
        }
        result.periods.push(p);
        if (!r.block) break;
        i = rests.indexOf(r.block);
      }
    }

    /* Finner hvilen som avslutter perioden. Hvile på 7–9 timer avslutter den også,
       med mindre den er første del av en gyldig delt hvile. */
    function findEnd(i, T0, window) {
      let best = 0, split = false;
      const z = T0 + window;
      for (let j = i; j < rests.length; j++) {
        const b = rests[j], within = restWithin(b, T0, z);
        best = Math.max(best, within);
        if (b.rest >= LIMITS.restReduced) return { block: b, best, split };
        if (b.rest >= 7 * H && !rests.slice(j + 1).some(k => k.s < z && restWithin(k, T0, z) >= LIMITS.restReduced)) return { block: b, best, split };
        if (within >= LIMITS.splitFirst) split = true;
      }
      return { block: null, best, split };
    }

    /* Flermannsbetjening: all kjøring etter første time må ha to førere. */
    function isCrew(a, z) {
      const inside = segs.filter(s => s.e > a && s.s < z && s.t !== 'U');
      return inside.some(s => s.crew && s.t !== 'R') && !inside.some(s => s.t === 'D' && !s.crew && s.e > a + H);
    }

    /* ---- Art. 6 nr. 2 og 3, art. 8 nr. 6: uke, to uker og ukehvil ---- */
    function weekly() {
      const zone = opt.zone, weeks = result.weeks;
      for (let w = weekStart(start, zone); w < end; w = nextWeek(w, zone)) {
        const z = nextWeek(w, zone);
        weeks.push({ from: w, to: z, complete: w >= start && z <= end, drive: sum(w, z, isDrive),
          work: sum(w, z, s => s.t === 'W' || (s.t === 'D' && s.ute)), avail: sum(w, z, s => s.t === 'A'), regular: false, reduced: null, uncertain: false });
      }
      weeks.forEach((w, k) => {
        if (w.drive > LIMITS.weekly) {
          add({ rule: 'ukentlig kjøretid', art: 'Art. 6 nr. 2', sev: over(w.drive, 60 * H, 65 * H, 70 * H), from: w.from, to: w.to, value: w.drive, limit: LIMITS.weekly, text: 'Ukentlig kjøretid over 56 timer' });
        }
        if (!k) return;
        w.fortnight = w.drive + weeks[k - 1].drive;
        if (w.fortnight > LIMITS.fortnight) {
          add({ rule: 'to ukers kjøretid', art: 'Art. 6 nr. 3', sev: over(w.fortnight, 100 * H, 105 * H, 112.5 * H), from: weeks[k - 1].from, to: w.to, value: w.fortnight, limit: LIMITS.fortnight, text: 'Samlet kjøretid over 90 timer i to uker på rad' });
        }
      });

      const wr = rests.filter(b => b.rest >= LIMITS.weeklyReduced);
      result.weeklyRests = wr.map(b => ({ from: b.s, to: b.e, rest: b.rest, regular: b.rest >= LIMITS.weeklyRest, unknown: b.unknown, block: b }));

      // Seks 24-timersperioder. Hvile helt i starten av dataene kan ha vært en ukehvil.
      const six = (from, to, openEnd) => {
        const x = to - from - LIMITS.sixDays;
        if (x > 0) add({ rule: 'ukehvil', art: 'Art. 8 nr. 6', sev: over(x, 3 * H, 12 * H), from, to, value: to - from, limit: LIMITS.sixDays,
          text: openEnd ? 'Ingen ukehvil påbegynt innen seks 24-timersperioder (fortsatt uten ved slutten av dataene)' : 'Ukehvil startet senere enn seks 24-timersperioder etter forrige ukehvil' });
      };
      let ref = rests.length && rests[0].s === start ? rests[0].e : start;
      for (const b of wr) { if (b.s > ref) six(ref, b.s); ref = b.e; }
      if (ref < end) {
        const last = rests[rests.length - 1];
        const ongoing = last && last.e === end ? last.s : end;
        six(ref, ongoing, true);
      }

      // Knytt hviler til uker. En hvil over ukeskiftet kan telles i én av ukene,
      // men er den lang nok til en egen ukehvil på 45 t i hver uke, dekker den alle.
      const overlap = (b, w) => Math.min(b.e, w.to) - Math.max(b.s, w.from);
      for (const r of result.weeklyRests.filter(x => x.regular)) {
        const touched = weeks.filter(w => overlap(r.block, w) > 0);
        const full = touched.filter(w => overlap(r.block, w) >= LIMITS.weeklyRest);
        if (r.rest >= touched.length * LIMITS.weeklyRest) touched.forEach(w => { w.regular = true; });
        else if (full.length) full.forEach(w => { w.regular = true; });
        else (touched.find(w => !w.regular) || touched[0]).regular = true;
      }
      for (const r of result.weeklyRests.filter(x => !x.regular)) {
        const touched = weeks.filter(w => overlap(r.block, w) > 0);
        if (r.from === start || r.to === end) { touched.forEach(w => { w.uncertain = true; }); r.truncated = true; continue; }
        const w = touched.find(x => !x.regular && !x.reduced);
        if (w) { w.reduced = r; r.week = w; }
      }

      const okay = w => w.regular || w.uncertain || !w.complete;
      const flag = (list, text) => {
        const best = Math.max(0, ...list.map(w => (w.reduced ? w.reduced.rest : 0)));
        add({ rule: 'ukehvil', art: 'Art. 8 nr. 6', sev: under(best, 42 * H, 36 * H), from: list[0].from, to: list[list.length - 1].to, value: best, limit: LIMITS.weeklyRest, text });
      };
      const maxRun = opt.international ? 2 : 1;
      let run = 0;
      weeks.forEach((w, k) => {
        run = okay(w) ? 0 : run + 1;
        if (run > maxRun) flag(weeks.slice(k - maxRun, k + 1), 'Ingen normal ukehvil (45 t) i ' + (maxRun === 1 ? 'to uker' : 'tre uker') + ' på rad');
        else if (opt.international && k >= 3) {
          const four = weeks.slice(k - 3, k + 1);
          if (four.filter(okay).length < 2) flag(four, 'Færre enn to normale ukehviler i en periode på fire uker');
        }
      });

      // Art. 8 nr. 6: kompensasjon samlet, sammen med en annen hvile på minst 9 timer, innen utgangen av tredje uke etter.
      const spent = new Map();
      for (const r of result.weeklyRests) {
        if (r.regular || !r.week) continue;
        let deadline = r.week.to;
        for (let k = 0; k < 3; k++) deadline = nextWeek(deadline, zone);
        const need = LIMITS.weeklyRest - r.rest;
        const match = takeBack(need, r.to, deadline);
        r.need = need; r.deadline = deadline;
        if (match) { r.comp = 'funnet'; r.compAt = match.s; }
        else if (deadline > end) r.comp = 'gjenstår';
        else {
          r.comp = 'mangler';
          add({ rule: 'kompensasjon', art: 'Art. 8 nr. 6', sev: 'OBS', from: r.from, to: deadline, value: 0, limit: need, text: 'Fant ingen samlet kompensasjon for redusert ukehvil innen fristen' });
        }
      }
      if (opt.homeward) homeward();
      for (const r of result.weeklyRests) { delete r.block; delete r.week; }

      /* Finner en hvil med nok ekstra tid til å ta igjen need minutter samlet, og holder av tiden. */
      function takeBack(need, from, deadline, home = null) {
        const match = rests.find(b => {
          if (b.s < from) return false;
          const own = result.weeklyRests.find(x => x.block === b);
          const base = own && own.regular ? LIMITS.weeklyRest : own && (own.week || b === home) ? Infinity : LIMITS.restReduced;
          const free = b.rest - base - (spent.get(b) || 0);
          return free >= need && b.s + need <= deadline;
        });
        if (match) spent.set(match, (spent.get(match) || 0) + need);
        return match;
      }

      /* Art. 12: inntil 1 time ekstra kjøring hjem eller til firmaet for å ta ukehvil (minst 24 t), inntil 2 timer
         når ukehvilen er minst 45 t og det var 30 min pause rett før. Hvilen må starte innen 15 timer (21 med to førere).
         Filen viser ikke hvor føreren kjørte eller hvorfor, så det må sjekkes for hånd. */
      function homeward() {
        const owed = new Map();
        for (const v of result.violations.filter(x => x.rule === 'daglig kjøretid' || x.rule === 'ukentlig kjøretid')) {
          const extra = v.value - v.limit;
          if (extra > LIMITS.homeLong) continue;
          let n = 0, at = null;
          for (const s of segs) {
            const a = Math.max(s.s, v.from), b = Math.min(s.e, v.to);
            if (b <= a || !isDrive(s)) continue;
            if (n + b - a > v.limit) { at = a + v.limit - n; break; }
            n += b - a;
          }
          const p = at !== null && result.periods.find(x => x.from <= at && x.to > at);
          if (!p || sum(p.to, v.to, isDrive) > 0) continue;
          const block = rests.find(b => b.s === p.to), need = extra > LIMITS.home ? LIMITS.weeklyRest : LIMITS.weeklyReduced;
          if (!block) continue;
          if (block.rest < need && block.e === end) { v.hint = 'ukehvilen er ikke ferdig i filen'; continue; }
          if (block.rest < LIMITS.weeklyReduced) continue; // ikke på vei til ukehvil
          const length = p.to - p.from, max = p.crew ? LIMITS.homeDayCrew : LIMITS.homeDay;
          const paused = extra <= LIMITS.home || blocksOf(isBreak).some(b => { const after = sum(b.e, p.to, isDrive); return b.e - b.s >= LIMITS.homeBreak && b.s >= p.from && b.e <= p.to && after >= extra && after <= LIMITS.homeLong; });
          if (length > max) { v.hint = `hvilen startet mer enn ${max / H} timer etter at dagen begynte`; continue; }
          if (block.rest < need) { v.hint = 'over 1 time ekstra krever ukehvil på minst 45 t'; continue; }
          if (!paused) { v.hint = 'over 1 time ekstra krever 30 min pause rett før'; continue; }
          result.violations.splice(result.violations.indexOf(v), 1);
          const x = { rule: v.rule, from: p.from, to: p.to, at, extra, value: v.value, limit: v.limit, rest: block.rest, length };
          result.extensions.push(x);
          if (!owed.has(p)) owed.set(p, []);
          owed.get(p).push(x);
        }
        // Samme ekstra kjøring kan bryte både dags- og ukesgrensen. Den tas igjen én gang.
        for (const [p, list] of owed) {
          const need = Math.max(...list.map(x => x.extra));
          let deadline = nextWeek(weekStart(list[0].at, zone), zone);
          for (let k = 0; k < 3; k++) deadline = nextWeek(deadline, zone);
          const match = takeBack(need, p.to, deadline, rests.find(b => b.s === p.to)), comp = match ? 'funnet' : deadline > end ? 'gjenstår' : 'mangler';
          for (const x of list) Object.assign(x, { need, deadline, comp, compAt: match ? match.s : null });
          if (comp === 'mangler') add({ rule: 'kompensasjon', art: 'Art. 12', sev: 'OBS', from: p.from, to: deadline, value: 0, limit: need, text: 'Fant ingen samlet hvile som tar igjen den ekstra kjøringen innen fristen' });
        }
      }
    }
  }

  /* Sammenhengende tid uten registrering på minst 14 døgn. Bare til varsling; påvirker ikke bruddene. */
  function gaps(segs, min = 14 * DAY) {
    const out = [];
    for (const s of segs) {
      if (s.t !== 'U') continue;
      const l = out[out.length - 1];
      if (l && l.to === s.s) l.to = s.e; else out.push({ from: s.s, to: s.e });
    }
    return out.filter(g => g.to - g.from >= min);
  }

  /* Fergeturer til visning. Samme tur fra kort og kjøretøy kan avvike noen minutter.
     noStart/noEnd: den andre registreringen finnes ikke i filen. */
  function ferries(conditions) {
    const out = [], near = 5; let open = null;
    for (const c of [...conditions].sort((a, b) => a.time - b.time)) {
      const last = out[out.length - 1];
      if (c.type === 3) {
        if (open !== null && c.time - open <= near) continue;
        if (open !== null) out.push({ from: open, to: open, noEnd: true });
        open = c.time;
      } else if (c.type === 4) {
        if (open !== null) { out.push({ from: open, to: c.time }); open = null; }
        else if (!last || c.time - last.to > near) out.push({ from: c.time, to: c.time, noStart: true });
      }
    }
    if (open !== null) out.push({ from: open, to: open, noEnd: true });
    return out;
  }

  root.Regler = { analyze, gaps, ferries, LIMITS, offset, toUtc, dayStart, weekStart, nextWeek };
})(typeof window !== 'undefined' ? window : globalThis);
