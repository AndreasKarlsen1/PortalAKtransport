(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const DAY = 1440;
  const NAMES = { D: 'Kjøring', W: 'Annet arbeid', A: 'Tilgjengelighet', R: 'Pause/hvile', U: 'Ikke registrert' };
  const SEV = { MSI: ['Mest alvorlig', '!!!'], VSI: ['Svært alvorlig', '!!'], SI: ['Alvorlig', '!'], MI: ['Mindre alvorlig', '·'], OBS: ['Må vurderes', '?'] };
  const NATION = { 1: 'A', 6: 'B', 7: 'BG', 8: 'BIH', 9: 'BY', 10: 'CH', 11: 'CY', 12: 'CZ', 13: 'D', 14: 'DK', 15: 'E', 16: 'EST', 17: 'F', 18: 'FIN', 19: 'FL', 21: 'UK', 23: 'GR', 24: 'H', 25: 'HR', 26: 'I', 27: 'IRL', 28: 'IS', 30: 'L', 31: 'LT', 32: 'LV', 33: 'M', 35: 'MD', 36: 'MK', 37: 'N', 38: 'NL', 39: 'P', 40: 'PL', 41: 'RO', 43: 'RUS', 44: 'S', 45: 'SK', 46: 'SLO', 48: 'TR', 49: 'UA' };
  const PLACE = ['Start arbeidsdag', 'Slutt arbeidsdag', 'Start (manuelt)', 'Slutt (manuelt)', 'Start (antatt)', 'Slutt (antatt)', 'Start (GNSS)', 'Slutt (GNSS)'];
  const COND = { 1: 'Ute av virkeområdet: start', 2: 'Ute av virkeområdet: slutt', 3: 'Ferge/tog: start', 4: 'Ferge/tog: slutt' };
  const EVENTS = { 1: 'Ugyldig kort satt inn', 2: 'Kortkonflikt', 3: 'Tidsoverlapping', 4: 'Kjøring uten gyldig kort', 5: 'Kort satt inn under kjøring', 6: 'Forrige kortøkt ikke riktig avsluttet', 7: 'Fartsoverskridelse', 8: 'Strømbrudd', 9: 'Feil i bevegelsesdata', 10: 'Bevegelseskonflikt', 11: 'Tidskonflikt', 12: 'Kommunikasjonsfeil' };

  let drivers = new Map(), selected = null, period = 'alt', range = { from: '', to: '' }, current = null, isDemo = false;
  let show = 'alle', onlyHits = false, openSettings = false, allWeeks = false, allDays = false, allFerries = false, withYear = false;
  const { tid, dogn, forklar } = Tekst;
  const ORDER = ['MSI', 'VSI', 'SI', 'MI', 'OBS'];
  const options = { zone: 'Europe/Oslo', unknownAsRest: true, international: true, bus: false };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const parts = t => new Date((t + Regler.offset(t, options.zone)) * 60000);
  const fDate = t => { const d = parts(t); return pad(d.getUTCDate()) + '.' + pad(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear(); };
  const fTime = t => { const d = parts(t); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
  const fBoth = t => (t ? fDate(t) + ' ' + fTime(t) : '–');
  const weekday = t => ['søn', 'man', 'tir', 'ons', 'tor', 'fre', 'lør'][parts(t).getUTCDay()];
  const fLong = t => ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'][parts(t).getUTCDay()] + ' ' + fDay(t);
  const fDay = t => { const d = parts(t); return d.getUTCDate() + '. ' + ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'][d.getUTCMonth()] + (withYear ? ' ' + d.getUTCFullYear() : ''); };
  const fSpan = t => `${weekday(t)}. ${fDay(t)} kl. ${fTime(t)}`;
  const dur = m => (m === null || m === undefined ? '–' : Math.floor(m / 60) + ':' + pad(Math.round(m) % 60));
  const iso = t => parts(t).toISOString().slice(0, 10);
  const fromIso = s => Regler.toUtc(Date.parse(s + 'T00:00:00Z') / 60000, options.zone);
  const reg = r => (NATION[r.nation] ? NATION[r.nation] + ' ' : '') + r.number;
  const sev = (s, label = true) => `<span class="sev ${s}"${label ? '' : ` title="${SEV[s][0]}"`}><i>${SEV[s][1]}</i>${label ? SEV[s][0] : ''}</span>`;
  const table = (head, rows) => rows.length
    ? `<div class="scroll"><table><thead><tr>${head.map(h => `<th${h[0] === '>' ? ' class="num"' : ''}>${h.replace('>', '')}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    : '<p class="muted">Ingen registreringer i perioden.</p>';
  function weekNo(t) {
    const d = parts(t + 3 * DAY), y = d.getUTCFullYear(); // torsdagen avgjør ukenummeret
    return 1 + Math.floor((Date.UTC(y, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(y, 0, 1)) / 604800000);
  }

  function message(text, bad) {
    const e = document.createElement('div');
    e.className = 'msg' + (bad ? ' bad' : ''); e.textContent = text; $('messages').append(e);
  }

  async function openFiles(files) {
    files = [...files];
    if (!files.length) return;
    if (isDemo) reset();
    $('messages').textContent = '';
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer()), folder = Mapper.folderFor(take(bytes, f.name));
        if (folder) waiting.push({ name: f.name, bytes, folder });
        else if (Mapper.supported() && dir) message(`${f.name}: mangler navn eller registreringsnummer og blir ikke lagt i en mappe.`);
      }
      catch (e) { message(`${f.name}: kunne ikke leses. ${e.message}`, true); }
    }
    render();
    fileAway(false);
  }

  /* Mapper på PC-en. Nye filer legges rett inn når nettleseren alt har tilgang, ellers etter ett trykk. */
  let dir = null, allowed = false, waiting = [], filed = new Map(), folderError = '', working = Promise.resolve();
  function fileAway(ask) { working = working.then(() => fileNow(ask)).catch(e => { folderError = e.message; }).then(folderHtml); return working; }
  async function fileNow(ask) {
    if (!dir) return;
    const mode = { mode: 'readwrite' };
    allowed = await dir.queryPermission(mode) === 'granted' || (ask && await dir.requestPermission(mode) === 'granted');
    if (!allowed) { if (ask) folderError = 'Nettleseren fikk ikke ja til å lagre i mappen. Trykk på knappen igjen og svar ja.'; return; }
    folderError = '';
    if (await Mapper.isSingle(dir)) { const n = dir.name; dir = null; await Mapper.forget(); throw new Error(`«${n}» ser ut til å være mappen til én fører eller bil. Velg hovedmappen som alle mappene ligger i.`); }
    while (waiting.length) {
      const f = waiting[0];
      let r;
      try { r = await Mapper.save(dir, f.folder, f.name, f.bytes); }
      catch (e) { throw e.name === 'NotFoundError' ? new Error(`Finner ikke mappen «${dir.name}». Er den flyttet eller har fått nytt navn, må du velge den på nytt.`) : e; }
      waiting.shift();
      const c = filed.get(r.folder) || { added: 0, old: 0 };
      c[r.added ? 'added' : 'old']++; filed.set(r.folder, c);
    }
  }
  async function pickFolder() {
    let d;
    try { d = await window.showDirectoryPicker({ id: 'ddd', mode: 'readwrite', startIn: 'desktop' }); }
    catch (e) { folderError = e.name === 'AbortError' ? 'Ingen mappe ble valgt. Du kan i stedet dra hovedmappen fra skrivebordet og slippe den her på siden.' : e.message; folderHtml(); return; }
    useFolder(d, true);
  }
  async function useFolder(d, ask) {
    dir = d; allowed = false; folderError = ''; await Mapper.remember(d); return fileAway(ask);
  }
  function folderHtml() {
    const e = $('mapper'), n = waiting.length, files = c => (c === 1 ? '1 fil' : c + ' filer');
    e.hidden = !Mapper.supported();
    const list = [...filed].map(([k, c]) => `<li><b>${esc(k)}</b>: ${[c.added ? files(c.added) + ' lagt inn' : '', c.old ? files(c.old) + ' lå der fra før' : ''].filter(Boolean).join(', ')}</li>`).join('');
    e.innerHTML = `<h2>Mapper på PC-en</h2>${dir
      ? `<p>${!allowed ? `Mappen «${esc(dir.name)}» er valgt. Nettleseren må få ja før filene kan legges der.` : n ? `${files(n)} er ikke lagt i mappene ennå.` : `Klar. Nye filer legges i «${esc(dir.name)}».`}</p>`
      : '<p>Programmet kan legge filene i riktig mappe for deg: førerkort etter navn, bilfiler etter registreringsnummer.</p><p><b>Dra hovedmappen fra skrivebordet og slipp den her på siden</b>, eller trykk Velg mappe.</p>'}
      ${list ? `<ul>${list}</ul>` : ''}${folderError ? `<p class="msg bad">${esc(folderError)}</p>` : ''}
      <div class="actions">${dir ? `${!allowed || n ? `<button class="primary" data-folder="save">${allowed ? 'Legg filene i mappene' : 'Gi tilgang til mappen'}</button>` : ''}<button data-folder="pick">Bytt mappe</button><button data-folder="off">Slå av</button>` : '<button data-folder="pick">Velg mappe</button>'}</div>`;
  }
  $('mapper').onclick = e => {
    const what = e.target.dataset.folder;
    if (what === 'pick') pickFolder();
    else if (what === 'save') fileAway(true);
    else if (what === 'off') { dir = null; folderError = ''; Mapper.forget(); folderHtml(); }
  };
  if (Mapper.supported()) Mapper.recall().then(d => { if (d && !dir) dir = d; fileAway(false); });

  function take(bytes, name) {
    const p = DDD.parse(bytes);
    p.warnings.forEach(w => message(`${name}: ${w}`));
    if (!p.drivers.length) message(`${name}: ingen førerkort funnet i kjøretøyfilen.`);
    DDD.mergeInto(drivers, p);
    if (!drivers.has(selected)) selected = drivers.size ? [...drivers.keys()][0] : null;
    return p;
  }

  function reset() { drivers = new Map(); selected = null; period = 'alt'; range = { from: '', to: '' }; show = 'alle'; onlyHits = allWeeks = allDays = allFerries = false; isDemo = false; $('messages').textContent = ''; }

  /* Valgt tidsrom: hele filen, de siste dagene i filen, eller egne datoer. */
  function limits(res) {
    if (period === 'valgt') return [range.from ? fromIso(range.from) : res.start, range.to ? Regler.dayStart(fromIso(range.to) + DAY + 720, options.zone) : res.end];
    if (period === 'alt') return [res.start, res.end];
    return [Math.max(res.start, Regler.dayStart(res.end - 1 - (period - 1) * DAY, options.zone)), res.end];
  }

  function render() {
    const has = drivers.size > 0;
    $('empty').hidden = has; $('report').hidden = !has;
    for (const id of ['pick', 'csv', 'print', 'clear']) $(id).hidden = !has;
    if (!has) { current = null; return; }
    const d = drivers.get(selected);
    const res = Regler.analyze(DDD.timeline(d), d.conditions, options);
    if (res.start === null) { current = null; $('report').innerHTML = controls(d, null) + '<section>Fant ingen kjøring eller hvile for denne føreren i filen.</section>'; return; }
    const [from, to] = limits(res);
    withYear = parts(from).getUTCFullYear() !== parts(to - 1).getUTCFullYear();
    const within = (a, b) => a < to && b > from;
    const violations = res.violations.filter(v => within(v.from, v.to));
    if (show !== 'alle' && !violations.some(v => v.sev === show)) show = 'alle';
    const gaps = Regler.gaps(res.segs).filter(g => within(g.from, g.to));
    const ferries = Regler.ferries(d.conditions).filter(f => f.from < to && f.to >= from);
    current = { d, res, violations, gaps, ferries };
    const sum = t => res.segs.reduce((n, s) => n + (s.t === t ? Math.max(0, Math.min(to, s.e) - Math.max(from, s.s)) : 0), 0);

    $('report').innerHTML = controls(d, res, from, to) + resultHtml(violations, sum, gaps, ferries) + weeksHtml(res, within, gaps) + ferriesHtml(res, ferries) + daysHtml(res, from, to, violations, gaps, ferries) +
      '<h2 class="more-title">Flere detaljer</h2>' + restsHtml(res, within, gaps) + periodsHtml(res, within) + otherHtml(d, from, to) + notes();
  }

  function controls(d, res, from, to) {
    const name = x => esc(`${x.firstNames || ''} ${x.surname || ''}`.trim() || 'Ukjent fører');
    const opts = [...drivers].map(([k, x]) => `<option value="${esc(k)}"${k === selected ? ' selected' : ''}>${name(x)}</option>`).join('');
    const check = (k, l, help) => `<label class="check"><input type="checkbox" data-opt="${k}"${options[k] ? ' checked' : ''}><span>${l}<small>${help}</small></span></label>`;
    const choice = (v, l) => `<option value="${v}"${String(period) === v ? ' selected' : ''}>${l}</option>`;
    return `<section><div class="who"><h2>${name(d)}</h2>${isDemo ? '<span class="tag">Eksempel, ikke ekte data</span>' : ''}</div>
      <p class="muted">${res ? `Viser ${fDate(from)} – ${fDate(to - 1)}. ` : ''}Førerkort ${esc(((/^[A-Z]{2}/.test(d.cardNumber || '') ? '' : NATION[d.nation] || '') + ' ' + (d.cardNumber || '')).trim())}${d.expires ? `, utløper ${fDate(d.expires)}` : ''}.</p>${options.international ? '<p class="muted">To korte ukehviler på rad er regnet som tillatt (internasjonal godstransport).</p>' : ''}${isDemo ? '' : expiry(d.expires)}
      <div class="controls no-print">
      ${drivers.size > 1 ? `<label>Fører<select data-ctl="driver">${opts}</select></label>` : ''}
      <label>Periode<select data-ctl="period">${choice('alt', 'Alt i filen')}${choice('28', 'Siste 28 dager i filen')}${choice('7', 'Siste 7 dager i filen')}${choice('valgt', 'Velg datoer')}</select></label>
      ${period === 'valgt' && res ? `<label>Fra<input type="date" data-ctl="from" value="${range.from || iso(res.start)}"></label><label>Til<input type="date" data-ctl="to" value="${range.to || iso(res.end - 1)}"></label>` : ''}
      </div>
      <details class="more settings no-print"${openSettings ? ' open' : ''}><summary>Innstillinger</summary>
      ${check('unknownAsRest', 'Regn tid uten registrering som hvile', 'Vanligvis på. Kortet er ofte ute av fartsskriveren om natten og i helgen.')}
      ${check('international', 'Tillat to korte ukehviler på rad', 'Gjelder internasjonal godstransport. Slå av for førere som bare kjører i Norge. Minst to av fire ukehviler må fortsatt være på 45 t.')}
      ${check('bus', 'Turbuss', 'Pausen kan deles i to deler på minst 15 minutter.')}
      <label class="field">Klokkeslett vises i<select data-ctl="zone"><option value="Europe/Oslo"${options.zone !== 'UTC' ? ' selected' : ''}>Norsk tid</option><option value="UTC"${options.zone === 'UTC' ? ' selected' : ''}>UTC (som i fartsskriveren)</option></select></label>
      </details></section>`;
  }

  /* Varsler når førerkortet til fartsskriveren er utløpt eller snart går ut. */
  function expiry(t) {
    if (!t) return '';
    const left = Math.ceil((t - Date.now() / 60000) / DAY);
    return left > 60 ? '' : `<p class="msg warn"><b>${left <= 0 ? 'Førerkortet i filen er utløpt.' : `Førerkortet utløper om ${left} ${left === 1 ? 'dag' : 'dager'}.`}</b> Har føreren fått nytt kort, kan du se bort fra dette.</p>`;
  }

  const moreButton = (key, n, what) => `<button class="no-print all" data-all="${key}">Vis alle ${n} ${what}</button>`;

  /* Svaret først: hvor mange mulige brudd, og hva de er. */
  function resultHtml(list, sum, gaps, ferries) {
    const obs = list.filter(v => v.sev === 'OBS').length, n = list.length - obs;
    const worst = list.filter(v => v.sev === 'MSI' || v.sev === 'VSI').length;
    const title = n ? `${n} ${n === 1 ? 'mulig' : 'mulige'} brudd` : 'Fant ingen brudd';
    const text = [n && worst ? (n === 1 ? 'Det regnes som svært alvorlig.' : `${worst} av dem regnes som svært ${worst === 1 ? 'alvorlig' : 'alvorlige'}.`) : '', obs ? `${obs} forhold må vurderes.` : '', !n && !obs ? (gaps.length ? 'Men deler av perioden mangler data og er ikke kontrollert.' : 'Kjøring, pauser og hvile er innenfor reglene som kontrolleres.') : ''].filter(Boolean).join(' ');
    const fact = (t, l) => `<div><dt>${l}</dt><dd>${tid(sum(t))}</dd></div>`;
    const chip = (k, l, c) => `<button data-show="${k}" aria-pressed="${show === k}">${l} <b>${c}</b></button>`;
    const groups = ORDER.map(s => [s, list.filter(v => v.sev === s)]).filter(g => g[1].length);
    const chips = groups.length > 1 ? `<div class="chips no-print" role="group" aria-label="Vis brudd etter alvorlighet">${chip('alle', 'Alle', list.length)}${groups.map(([s, g]) => chip(s, SEV[s][0], g.length)).join('')}</div>` : '';
    return `<section class="result ${n ? 'bad' : obs || gaps.length ? 'look' : 'good'}"><h2>${title}</h2>${text ? `<p>${text}</p>` : ''}${gapHtml(gaps)}
      <dl class="facts">${fact('D', 'Kjøring')}${fact('W', 'Annet arbeid')}${fact('A', 'Tilgjengelighet')}<div><dt>Ferge/tog</dt><dd>${ferries.length} ${ferries.length === 1 ? 'tur' : 'turer'}</dd></div></dl></section>` +
      (list.length ? `<section><h2>${n ? 'Hva er feil?' : 'Hva bør sjekkes?'}</h2>${chips}<div class="cards">${groups.filter(g => show === 'alle' || g[0] === show).flatMap(g => g[1]).map(card).join('')}</div></section>` : '');
  }

  /* Lange hull regnes som hvile, og må derfor ikke se ut som godkjent tid. */
  const days = g => Math.floor((g.to - g.from) / DAY);
  const gapHtml = gaps => (gaps.length ? `<div class="msg warn"><b>Mangler data. ${gaps.length === 1 ? 'Denne perioden' : 'Disse periodene'} er ikke kontrollert:</b><ul>${gaps.map(g => `<li>${fDate(g.from)} – ${fDate(g.to)} (${days(g)} døgn)</li>`).join('')}</ul>Det kan være ferie eller annet fravær. Har føreren kjørt i perioden, mangler det en fil, for eksempel fra et gammelt førerkort.</div>` : '');

  function card(v) {
    const f = forklar(v, fSpan), t = v.at || v.from;
    return `<article class="card ${v.sev}">${sev(v.sev)}<h3>${esc(f.tittel)}</h3><p class="when">${fLong(t)}${v.at ? ', grensen passert kl. ' + fTime(v.at) : ''}</p>
      <p>${esc(f.hva)}${f.avvik ? ` <b>${f.avvik}.</b>` : ''}</p>${v.unsure ? '<p class="muted">Noe av tiden mangler registrering. Sjekk mot andre opplysninger.</p>' : ''}
      <div class="foot"><button class="no-print" data-go="${t}">Se dagen</button><details><summary>Hva er regelen?</summary><p>${esc(f.regel)}</p><p class="muted">${v.art} i forordning 561/2006</p></details></div></article>`;
  }

  function weeksHtml(res, within, gaps) {
    const inGap = w => gaps.some(g => g.from <= w.from && g.to >= w.to), touch = w => gaps.some(g => g.from < w.to && g.to > w.from);
    const rest = w => (inGap(w) ? 'Ingen data, ikke kontrollert' : touch(w) ? 'Mangler data i deler av uken, ukehvilen er usikker' : w.regular ? 'Lang ukehvil, minst 45 t' : w.reduced ? `Kort ukehvil, ${tid(w.reduced.rest)}` : w.uncertain || !w.complete ? 'Ukehvilen kan ikke avgjøres, filen mangler data' : 'Fant ingen ukehvil');
    const meter = (v, max, l) => `<div class="meter${v > max ? ' over' : ''}"><span>${l}</span><i aria-hidden="true"><b style="width:${Math.min(100, v / max * 100)}%"></b></i><span><strong>${tid(v)}</strong> av ${tid(max)}${v > max ? ', over grensen' : ''}</span></div>`;
    const rows = res.weeks.filter(w => within(w.from, w.to)).reverse().map(w => `<article class="week"><div><h3>Uke ${weekNo(w.from)}</h3><p class="muted">${fDay(w.from)} – ${fDay(w.to - 1)}${w.complete ? '' : '<br>Filen dekker bare deler av uken'}</p></div>
      <div>${meter(w.drive, 56 * 60, 'Kjøring')}${w.fortnight === undefined ? '' : meter(w.fortnight, 90 * 60, 'Med uken før')}</div><p>${rest(w)}</p></article>`);
    return `<section><h2>Uke for uke</h2>${(allWeeks ? rows : rows.slice(0, 6)).join('')}${!allWeeks && rows.length > 6 ? moreButton('weeks', rows.length, 'ukene') : ''}</section>`;
  }

  /* Ferge og tog: turene føreren har registrert, og om hvilen om bord ble avbrutt. */
  const ferryTime = f => (f.noEnd ? 'slutt er ikke registrert' : f.noStart ? 'start er ikke registrert' : tid(f.to - f.from));
  const ferryText = f => (f.noEnd || f.noStart ? `${fTime(f.from)}, ${ferryTime(f)}` : `${fTime(f.from)}–${fTime(f.to)} (${ferryTime(f)})`);
  const ferryRest = (res, f) => (res.rests || []).find(b => b.ferry && f.from >= b.s - 30 && f.from <= b.e);
  function ferriesHtml(res, ferries) {
    const rows = [...ferries].reverse().map(f => {
      const on = Object.entries(res.segs.reduce((m, s) => { const n = Math.min(f.to, s.e) - Math.max(f.from, s.s); if (n > 0) m[s.t] = (m[s.t] || 0) + n; return m; }, {})).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${NAMES[t]} ${tid(n)}`).join(', ');
      const b = ferryRest(res, f), lost = b ? b.cuts.reduce((n, c) => n + c[1] - c[0], 0) : 0;
      return `<tr><td class="when">${weekday(f.from)}. ${fDate(f.from)}</td><td class="when">${f.noStart ? 'Ikke registrert' : fTime(f.from)}</td><td class="when">${f.noEnd ? 'Ikke registrert' : (fDate(f.to) === fDate(f.from) ? '' : weekday(f.to) + '. ') + fTime(f.to)}</td><td class="num">${f.noEnd || f.noStart ? '–' : tid(f.to - f.from)}</td><td>${on || '–'}</td><td>${b ? `Ja, ${tid(b.rest)} hvil med ${tid(lost)} avbrudd` : ''}</td></tr>`;
    });
    return `<section><h2>Ferge og tog</h2>${rows.length ? `<p class="muted">Turer føreren har registrert i fartsskriveren.</p>${table(['Dato', 'Start', 'Slutt', '>Varighet', 'Registrert om bord', 'Avbrutt hvil godtatt'], allFerries ? rows : rows.slice(0, 6))}${!allFerries && rows.length > 6 ? moreButton('ferries', rows.length, 'turene') : ''}` : '<p>Ingen ferge eller tog er registrert i perioden.</p>'}
      <p class="notes">Føreren må selv velge ferge/tog i fartsskriveren. Turer uten dette vises ikke her. Kortet har plass til et begrenset antall, så eldre turer kan mangle. Avbrutt hvil er bare lov når føreren har køye tilgjengelig, og det kan ikke filen vise.</p></section>`;
  }

  function daysHtml(res, from, to, violations, gaps, ferries) {
    const out = [];
    let i = 0, hidden = 0;
    for (let a = Regler.dayStart(Math.max(from, res.start), options.zone); a < Math.min(to, res.end);) {
      const b = Regler.dayStart(a + DAY + 720, options.zone), len = b - a;
      while (i < res.segs.length && res.segs[i].e <= a) i++;
      let bars = '', drive = 0;
      for (let k = i; k < res.segs.length && res.segs[k].s < b; k++) {
        const s = res.segs[k], x = Math.max(a, s.s), y = Math.min(b, s.e);
        if (s.t === 'D' && !s.ute) drive += y - x;
        bars += `<span class="seg ${s.t}" style="left:${(x - a) / len * 100}%;width:${(y - x) / len * 100}%" data-tip="${label(s)}\n${fTime(s.s)}–${fTime(s.e)} (${tid(s.e - s.s)})"></span>`;
      }
      const boats = ferries.filter(f => f.from < b && (f.to > a || f.from >= a));
      for (const f of boats) bars += `<span class="seg F" style="left:${(Math.max(a, f.from) - a) / len * 100}%;width:${Math.max(0, Math.min(b, f.to) - Math.max(a, f.from)) / len * 100}%" data-tip="Ferge/tog\n${ferryText(f)}"></span>`;
      const hits = violations.filter(v => { const t = v.at || v.from; return t >= a && t < b; });
      if (onlyHits && !hits.length) hidden++;
      else out.push(`<details class="day" data-from="${a}" data-to="${b}"><summary><span class="date">${weekday(a)}. ${fDay(a)}</span><span class="bar" aria-hidden="true">${bars}</span><span class="sum">${drive ? 'Kjørte ' + tid(drive) : gaps.some(g => g.from <= a && g.to >= b) ? 'Ingen data' : 'Ingen kjøring'}${boats.length ? '<small>Ferge/tog</small>' : ''}</span><span class="hits">${hits.length ? hits.length + ' å se på' : ''}</span></summary>
        <div class="open">${boats.map(f => `<p><b>Ferge/tog</b> ${ferryText(f)}</p>`).join('')}${hits.map(v => `<p>${sev(v.sev)}: ${esc(forklar(v, fSpan).tittel)}</p>`).join('')}<div class="list"></div></div></details>`);
      a = b;
    }
    out.reverse();
    const total = out.length, cut = !allDays && !onlyHits && total > 31;
    if (cut) out.length = 28;
    const legend = Object.keys(NAMES).map(k => `<span><i class="${k}"></i>${NAMES[k]}</span>`).join('') + '<span><i class="F"></i>Ferge/tog</span>';
    const axis = '<div class="axis" aria-hidden="true"><span class="ticks">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => `<span>${pad(h)}</span>`).join('') + '</span></div>';
    const any = violations.length ? `<label class="check no-print"><input type="checkbox" data-hits${onlyHits ? ' checked' : ''}><span>Vis bare dager med noe å se på</span></label>` : '';
    return `<section><h2>Dag for dag</h2><p class="muted">Hver linje er ett døgn fra kl. 00 til 24. Trykk på en dag for å se klokkeslettene.</p>${any}<div class="legend">${legend}</div><div class="days">${axis}${out.join('') || '<p class="muted">Ingen dager å vise i perioden.</p>'}</div>${cut ? moreButton('days', total, 'dagene') : ''}${hidden ? `<p class="muted">${hidden} ${hidden === 1 ? 'dag' : 'dager'} uten funn er skjult.</p>` : ''}</section>`;
  }

  const label = s => NAMES[s.t] + (s.ute ? ' (utenfor reglene)' : '') + (s.crew ? ' – to førere' : '') + (s.co ? ', medfører' : '') + (s.manual ? ' – lagt inn for hånd' : '');

  function dayList(el) {
    const a = +el.dataset.from, b = +el.dataset.to;
    const rows = current.res.segs.filter(s => s.e > a && s.s < b).map(s => `<tr><td class="when">${fTime(Math.max(a, s.s))}–${s.e >= b ? '24:00' : fTime(s.e)}</td><td>${label(s)}</td><td class="num">${tid(Math.min(b, s.e) - Math.max(a, s.s))}</td></tr>`);
    el.querySelector('.list').innerHTML = table(['Klokkeslett', 'Hva', '>Hvor lenge'], rows);
  }

  const box = (t, h, attr = '') => `<section class="fold"><details class="more"${attr}><summary>${t}</summary>${h}</details></section>`;

  function periodsHtml(res, within) {
    const kind = { normal: 'Vanlig, minst 11 t', redusert: 'Kort, minst 9 t', delt: 'Delt, 3 t + 9 t', ukehvil: 'Gikk over i ukehvil', 'for kort': 'For kort' };
    const rows = res.periods.filter(p => within(p.from, p.to)).map(p => `<tr><td class="when">${fBoth(p.from)}</td><td class="when">${p.open ? 'Ikke avsluttet' : fBoth(p.to)}</td><td class="num">${tid(p.drive)}${p.extended ? ' *' : ''}</td><td class="num">${tid(p.work)}</td><td class="num">${tid(p.rest)}</td><td class="num">${tid(p.inWindow)}</td><td>${kind[p.restKind] || 'Ikke vurdert'}</td><td>${p.crew ? 'Ja' : ''}</td></tr>`);
    return box('Arbeidsdager og døgnhvil', table(['Start', 'Slutt', '>Kjøring', '>Annet arbeid', '>Hvil etterpå', '>Hvil innen fristen', 'Døgnhvil', 'To førere'], rows) + '<p class="notes">* Over 9 timer. Bruker én av ukens to dager med inntil 10 timer.</p>');
  }

  function restsHtml(res, within, gaps) {
    const comp = r => (r.comp === 'funnet' ? `${tid(r.need)} ser ut til å være tatt igjen fra ${fBoth(r.compAt)}` : r.comp === 'mangler' ? `${tid(r.need)} er ikke tatt igjen, fristen var ${fBoth(r.deadline)}` : r.comp ? `${tid(r.need)} må tas igjen innen ${fBoth(r.deadline)}` : '');
    const rows = res.weeklyRests.filter(r => within(r.from, r.to)).map(r => `<tr><td class="when">${fBoth(r.from)}</td><td class="when">${fBoth(r.to)}</td><td class="num">${dogn(r.rest)}</td><td>${gaps.some(g => g.from < r.to && g.to > r.from) ? 'Usikker, mangler data' : r.regular ? 'Lang' : r.truncated ? 'Usikker, filen starter eller slutter her' : 'Kort'}</td><td>${comp(r)}</td></tr>`);
    return box('Ukehviler', table(['Fra', 'Til', '>Hvor lenge', 'Type', 'Timer som må tas igjen'], rows), ' data-print');
  }

  function otherHtml(d, from, to) {
    const on = t => t >= from && t < to;
    const veh = d.vehicles.filter(v => v.first < to && (v.last || v.first) >= from).map(v => `<tr><td>${esc(reg(v.reg))}</td><td class="when">${fBoth(v.first)}</td><td class="when">${fBoth(v.last)}</td><td class="num">${v.odoBegin !== null && v.odoEnd !== null && v.odoEnd >= v.odoBegin ? v.odoEnd - v.odoBegin : '–'}</td></tr>`);
    const pl = [...d.places.map(p => ({ t: p.time, x: PLACE[p.type] || 'Type ' + p.type, c: NATION[p.country] || '' })), ...d.conditions.map(c => ({ t: c.time, x: COND[c.type] || 'Type ' + c.type, c: '' }))]
      .filter(p => on(p.t)).sort((a, b) => a.t - b.t).map(p => `<tr><td class="when">${fBoth(p.t)}</td><td>${esc(p.x)}</td><td>${p.c}</td></tr>`);
    const ev = d.events.filter(e => on(e.begin)).map(e => `<tr><td class="when">${fBoth(e.begin)}</td><td class="when">${fBoth(e.end)}</td><td>${e.kind}</td><td>${esc(EVENTS[e.code] || 'Kode 0x' + e.code.toString(16).padStart(2, '0'))}</td><td>${esc(reg(e.reg))}</td></tr>`);
    return box('Kjøretøy og kilometer', table(['Bil', 'Fra', 'Til', '>Km'], veh)) + box('Start, slutt og ferge', table(['Tid', 'Registrering', 'Land'], pl)) + box('Feilmeldinger fra fartsskriveren', table(['Fra', 'Til', 'Type', 'Beskrivelse', 'Bil'], ev));
  }

  const notes = () => `<p class="notes">Resultatet er veiledende og ikke en juridisk avgjørelse. Programmet kontrollerer ikke arbeidstid, digitale signaturer, unntak ved uforutsette forhold (art. 12) eller nasjonale unntak.</p>`;
  function exportCsv() {
    if (!current) return;
    const cell = s => { s = String(s ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const { d, violations, gaps, ferries } = current;
    const rows = [['Fører', 'Kortnummer', 'Alvorlighet', 'Regel', 'Hjemmel', 'Fra', 'Til', 'Registrert (t:min)', 'Krav (t:min)', 'Beskrivelse', 'Usikkert grunnlag']];
    for (const v of violations) rows.push([`${d.surname}, ${d.firstNames}`, d.cardNumber, SEV[v.sev][0], v.rule, v.art, fBoth(v.from), fBoth(v.to), v.sev === 'OBS' ? '' : dur(v.value), dur(v.limit), v.text, v.unsure ? 'ja' : '']);
    for (const g of gaps) rows.push([`${d.surname}, ${d.firstNames}`, d.cardNumber, 'Ikke kontrollert', 'mangler data', '', fBoth(g.from), fBoth(g.to), '', '', `Mangler data i ${days(g)} døgn`, 'ja']);
    for (const f of ferries) rows.push([`${d.surname}, ${d.firstNames}`, d.cardNumber, 'Opplysning', 'ferge/tog', '', f.noStart ? '' : fBoth(f.from), f.noEnd ? '' : fBoth(f.to), f.noEnd || f.noStart ? '' : dur(f.to - f.from), '', 'Ferge/tog registrert i fartsskriveren', '']);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv' }));
    a.download = 'kjore-og-hviletid.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  $('pick').onclick = $('start').onclick = () => $('file').click();
  $('file').onchange = e => { openFiles(e.target.files).then(() => { e.target.value = ''; }); };
  $('demo').onclick = () => { reset(); take(Demo.demoFile(), 'Eksempel'); isDemo = true; render(); };
  $('clear').onclick = () => { reset(); waiting = []; filed = new Map(); folderError = ''; render(); folderHtml(); };
  $('csv').onclick = exportCsv;
  $('print').onclick = () => window.print();
  addEventListener('beforeprint', () => document.querySelectorAll('[data-print]:not([open])').forEach(e => { e.open = true; e.dataset.print = 'lukk'; }));
  addEventListener('afterprint', () => document.querySelectorAll('[data-print="lukk"]').forEach(e => { e.open = false; e.dataset.print = ''; }));

  let depth = 0;
  addEventListener('dragenter', e => { e.preventDefault(); depth++; document.body.classList.add('dragging'); });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); dropped(e.dataTransfer); });
  /* En mappe som slippes på siden, blir hovedmappen. Filer åpnes som vanlig. */
  async function dropped(data) {
    const items = [...(data.items || [])].filter(i => i.kind === 'file'), folders = items.filter(i => { const x = i.webkitGetAsEntry && i.webkitGetAsEntry(); return x && x.isDirectory; });
    if (!folders.length) return openFiles(data.files);
    const files = items.filter(i => !folders.includes(i)).map(i => i.getAsFile()).filter(Boolean); // må hentes før første await
    const handle = Mapper.supported() && folders[0].getAsFileSystemHandle ? folders[0].getAsFileSystemHandle() : null;
    if (files.length) openFiles(files);
    if (!handle) { message('Mapper kan bare brukes i Edge og Chrome på PC. Velg filene i stedet.', true); return; }
    try { const d = await handle; if (d) await useFolder(d, false); }
    catch (e) { folderError = e.message; folderHtml(); }
    $('mapper').scrollIntoView({ block: 'center' });
  }

  $('report').addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.opt) options[t.dataset.opt] = t.checked;
    else if ('hits' in t.dataset) onlyHits = t.checked;
    else if (t.dataset.ctl === 'driver') { selected = t.value; range = { from: '', to: '' }; show = 'alle'; }
    else if (t.dataset.ctl === 'period') period = t.value;
    else if (t.dataset.ctl === 'zone') options.zone = t.value;
    else if (t.dataset.ctl) range[t.dataset.ctl] = t.value;
    else return;
    const key = t.dataset.opt ? `[data-opt="${t.dataset.opt}"]` : t.dataset.ctl ? `[data-ctl="${t.dataset.ctl}"]` : '[data-hits]';
    render();
    document.querySelector(key)?.focus({ preventScroll: true });
  });
  $('report').addEventListener('click', e => {
    const chip = e.target.closest('[data-show]');
    if (chip) { show = chip.dataset.show; render(); document.querySelector(`[data-show="${show}"]`)?.focus({ preventScroll: true }); return; }
    const more = e.target.closest('[data-all]');
    if (more) { if (more.dataset.all === 'weeks') allWeeks = true; else if (more.dataset.all === 'ferries') allFerries = true; else allDays = true; render(); return; }
    const b = e.target.closest('[data-go]');
    if (!b) return;
    const t = +b.dataset.go, find = () => all.find(x => t >= +x.dataset.from && t < +x.dataset.to);
    let all = [...document.querySelectorAll('.day')];
    if (!find() && !allDays) { allDays = true; render(); all = [...document.querySelectorAll('.day')]; }
    const el = find() || all[all.length - 1];
    all.forEach(x => x.classList.toggle('hit', x === el));
    el.open = true; el.scrollIntoView({ block: 'center' });
  });
  $('report').addEventListener('toggle', e => { if (e.target.classList.contains('settings')) openSettings = e.target.open; if (e.target.classList.contains('day') && e.target.open) dayList(e.target); }, true);

  const tip = $('tip');
  addEventListener('pointermove', e => {
    const s = e.target.closest && e.target.closest('[data-tip]');
    tip.hidden = !s;
    if (!s) return;
    tip.textContent = s.dataset.tip;
    tip.style.left = Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8) + 'px';
    tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 12) + 'px';
  });
})();
