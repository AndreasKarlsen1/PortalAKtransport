/* Leter etter mønstre i bruddene. Minst tre brudd må peke samme vei, så tilfeldigheter ikke blir kalt mønstre. Tid er minutter. */
(function (root) {
  'use strict';
  const MIN = 3, DAY = 1440, H = 60, NEAR = 15;
  const DAILY = ['pause', 'daglig kjøretid', 'døgnhvil'], DRIVING = ['pause', 'daglig kjøretid', 'ukentlig kjøretid', 'to ukers kjøretid'];
  const GROUPS = [
    [['pause'], 'for lang kjøring uten pause', 'Legg inn pausen i ruten før turen starter, og stopp i god tid før 4 t 30 min.'],
    [['daglig kjøretid'], 'for mye kjøring per dag', 'Se på lengden på turene. 10 t kjøring er bare lov to dager i uken.'],
    [['døgnhvil'], 'for kort døgnhvil', 'Se på når dagen starter og slutter. Hvilen må være ferdig innen 24 timer etter forrige hvile.'],
    [['ukentlig kjøretid', 'to ukers kjøretid'], 'for mye kjøring per uke', 'Fordel turene jevnere mellom ukene eller mellom førerne.'],
    [['ukehvil'], 'ukehvil som mangler eller kommer for sent', 'Planlegg ukehvilen først, og legg turene rundt den.']
  ];
  const DAYS = ['søndager', 'mandager', 'tirsdager', 'onsdager', 'torsdager', 'fredager', 'lørdager'];
  const pad = n => String(n).padStart(2, '0');

  /* res: fra Regler.analyze. list: bruddene i valgt periode. Gir [{ tittel, tekst, rad, treff }]. */
  function finn(res, list, from, to, zone, unknownAsRest = true) {
    const all = list.filter(v => v.sev !== 'OBS'), out = [], total = all.length;
    if (total < MIN) return out;
    const time = v => v.at || v.from, local = t => t + Regler.offset(t, zone), date = t => Math.floor(local(t) / DAY);
    const most = (n, of, share) => n >= MIN && n / of >= share;
    const av = (n, of, what = 'bruddene') => (n === of ? `Alle ${n} ${what}` : `${n} av de ${of} ${what}`);
    const add = (tittel, tekst, rad, treff) => out.push({ tittel, tekst, rad, treff });

    // Samme regel igjen og igjen
    for (const [rules, name, tip] of GROUPS) {
      const hits = all.filter(v => rules.includes(v.rule));
      if (most(hits.length, total, 0.5)) add('Samme type brudd går igjen', `${av(hits.length, total)} gjelder ${name}.`, tip, hits);
    }

    // Hva som gikk galt med pausen
    const pauses = all.filter(v => v.rule === 'pause');
    const kinds = { sen: [], kort: [], rekke: [], ingen: [] };
    for (const v of pauses) {
      const b = breaks(res.segs, v.from, v.to, unknownAsRest), i = b.findIndex(x => x >= 30);
      if (v.value - v.limit <= NEAR) kinds.sen.push(v);
      else if (i >= 0 && b.slice(i + 1).some(x => x >= 15 && x < 30)) kinds.rekke.push(v);
      else if (b.some(x => x >= 15)) kinds.kort.push(v);
      else kinds.ingen.push(v);
    }
    const late = most(kinds.sen.length, pauses.length, 0.6);
    if (late) add('Pausen kommer litt for sent', `${av(kinds.sen.length, pauses.length, 'pausebruddene')} er på ${NEAR} min eller mindre.`, 'Start pausen et kvarter tidligere. Ved delt pause må også den siste delen på 30 min starte før 4 t 30 min kjøring.', kinds.sen);
    if (most(kinds.rekke.length, pauses.length, 0.6)) add('Pausen deles i feil rekkefølge', `${av(kinds.rekke.length, pauses.length, 'pausebruddene')} har den lange delen først.`, 'Ved delt pause må delen på minst 15 min komme først, og delen på minst 30 min til slutt.', kinds.rekke);
    if (most(kinds.kort.length, pauses.length, 0.6)) add('Føreren stopper, men pausen er for kort', `${av(kinds.kort.length, pauses.length, 'pausebruddene')} har en pause underveis som ikke var lang nok.`, 'Pausen må være på 45 min, eller deles i minst 15 min og så minst 30 min.', kinds.kort);
    if (most(kinds.ingen.length, pauses.length, 0.6)) add('Føreren kjører uten å stoppe', `${av(kinds.ingen.length, pauses.length, 'pausebruddene')} har ingen pause på minst 15 min underveis.`, 'Finn faste stoppesteder på ruten før 4 t 30 min er kjørt.', kinds.ingen);

    // Hvilen er over 9 t, men de tre tillatte korte hvilene er brukt opp
    const rests = all.filter(v => v.rule === 'døgnhvil'), used = rests.filter(v => v.limit === 11 * H && v.value >= 9 * H);
    if (most(used.length, rests.length, 0.6)) add('De korte døgnhvilene brukes opp', `${av(used.length, rests.length, 'bruddene på døgnhvil')} kom etter at de tre tillatte korte hvilene var brukt.`, 'Legg inn en døgnhvil på 11 t tidligere i uken.', used);

    // Små overskridelser
    const diff = v => (DRIVING.includes(v.rule) ? v.value - v.limit : v.rule === 'døgnhvil' ? v.limit - v.value : Infinity);
    const near = all.filter(v => diff(v) <= NEAR);
    if (most(near.length, total, 0.6) && !(late && near.length - kinds.sen.length < MIN)) add('Det er snakk om få minutter', `${av(near.length, total)} er på ${NEAR} min eller mindre.`, 'Litt bedre margin i planen er trolig nok til å unngå disse.', near);

    // Ukedag. Flere brudd samme dag teller som én dag.
    const daily = all.filter(v => DAILY.includes(v.rule)), dates = new Set(daily.map(v => date(time(v))));
    for (let d = 0; d < 7; d++) {
      const same = [...dates].filter(x => (x + 4) % 7 === d); // dag 0 var en torsdag
      if (most(same.length, dates.size, 0.6)) add(`Bruddene skjer på ${DAYS[d]}`, `${same.length} av ${dates.size} dager med brudd er ${DAYS[d]}.`, `Sammenlign turene på ${DAYS[d]} med resten av uken.`, daily.filter(v => same.includes(date(time(v)))));
    }

    // Klokkeslett for når pausen skulle vært tatt
    const clock = pauses.filter(v => v.at).map(v => [((local(v.at) % DAY) + DAY) % DAY, v]);
    let best = { n: [], a: 0 };
    for (let h = 0; h < 24; h++) { const n = clock.filter(c => (c[0] - h * H + DAY) % DAY < 3 * H).map(c => c[1]); if (n.length > best.n.length) best = { n, a: h }; }
    if (most(best.n.length, pauses.length, 0.6)) add('Pausen glipper på samme tid av dagen', `${av(best.n.length, pauses.length, 'pausebruddene')} skjer mellom kl. ${pad(best.a)} og ${pad((best.a + 3) % 24)}.`, `Planlegg pausen før kl. ${pad(best.a)} på disse turene.`, best.n);

    // Uke etter uke, og om det blir flere eller færre. Regnes mot dager med kjøring, så ferie og hull ikke forstyrrer.
    const drove = new Set();
    for (const s of res.segs) if (s.t === 'D' && s.e > from && s.s < to) drove.add(date(Math.max(from, s.s)));
    const week = d => Math.floor((d + 3) / 7), weeks = new Set([...drove].map(week)), hitWeeks = new Set(daily.map(v => week(date(time(v)))));
    if (weeks.size >= 4 && hitWeeks.size / weeks.size >= 0.75) add('Det skjer nesten hver uke', `Det er brudd i ${hitWeeks.size} av ${weeks.size} uker med kjøring.`, 'Når det gjentar seg så ofte, bør kjøreplanen endres, ikke bare enkeltturene.', daily);
    const sorted = [...drove].sort((a, b) => a - b), mid = sorted[Math.floor(sorted.length / 2)];
    if (sorted.length >= 16 && daily.length >= 6) {
      const last = daily.filter(v => date(time(v)) >= mid), early = daily.filter(v => date(time(v)) < mid);
      if (last.length - early.length >= MIN && last.length >= 2 * early.length) add('Det blir flere brudd', `${early.length} brudd i første halvdel av perioden, ${last.length} i siste.`, 'Se etter hva som er nytt: rute, kunde, bil eller tider.', last);
      if (early.length - last.length >= MIN && early.length >= 2 * last.length) add('Det blir færre brudd', `${early.length} brudd i første halvdel av perioden, ${last.length} i siste.`, 'Utviklingen går riktig vei.', early);
    }
    return out;
  }

  /* Pausene i rekkefølge mellom to tidspunkt. Tid uten registrering regnes som pause når innstillingen er på. */
  function breaks(segs, a, b, unknownAsRest) {
    const out = [];
    let end = null;
    for (const s of segs) {
      if (s.e <= a || s.s >= b || !(s.t === 'R' || (s.t === 'U' && unknownAsRest) || (s.t === 'A' && s.co))) continue;
      const len = Math.min(b, s.e) - Math.max(a, s.s);
      if (end === s.s) out[out.length - 1] += len; else out.push(len);
      end = s.e;
    }
    return out;
  }

  root.Monster = { finn };
})(typeof window !== 'undefined' ? window : globalThis);
