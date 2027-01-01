(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const DAY = 1440;
  const NAMES = { D: 'Kjøring', W: 'Annet arbeid', A: 'Tilgjengelighet', R: 'Pause/hvile', U: 'Ikke registrert' };
  const HELP = { D: 'Bilen kjører', W: 'Lasting, lossing, kontroll og annet arbeid', A: 'Venter, men må være klar til å kjøre', R: 'Fri fra alt arbeid' };
  /* Reglene samlet slik føreren møter dem. Symbolet viser om det gjelder kjøring eller hvile. */
  const CHECKS = [['Pause', 'R', ['pause'], '45 min etter 4 t 30 min kjøring'], ['Kjøring per dag', 'D', ['daglig kjøretid'], '9 t, to ganger i uken 10 t'], ['Døgnhvil', 'R', ['døgnhvil'], '11 t, kan kortes til 9 t'],
    ['Kjøring per uke', 'D', ['ukentlig kjøretid', 'to ukers kjøretid'], '56 t, og 90 t på to uker'], ['Ukehvil', 'R', ['ukehvil', 'kompensasjon'], '45 t, kan kortes til 24 t']];
  const icon = t => `<svg class="ico" aria-hidden="true"><use href="#i-${t}"/></svg>`;
  const badge = t => `<span class="badge ${t}">${icon(t)}</span>`;
  const ruleIcon = rule => (CHECKS.find(c => c[2].includes(rule)) || [0, 'U'])[1];
  const SEV = { MSI: ['Mest alvorlig', '!!!'], VSI: ['Svært alvorlig', '!!'], SI: ['Alvorlig', '!'], MI: ['Mindre alvorlig', '·'], OBS: ['Må vurderes', '?'] };
  const NATION = { 1: 'A', 6: 'B', 7: 'BG', 8: 'BIH', 9: 'BY', 10: 'CH', 11: 'CY', 12: 'CZ', 13: 'D', 14: 'DK', 15: 'E', 16: 'EST', 17: 'F', 18: 'FIN', 19: 'FL', 21: 'UK', 23: 'GR', 24: 'H', 25: 'HR', 26: 'I', 27: 'IRL', 28: 'IS', 30: 'L', 31: 'LT', 32: 'LV', 33: 'M', 35: 'MD', 36: 'MK', 37: 'N', 38: 'NL', 39: 'P', 40: 'PL', 41: 'RO', 43: 'RUS', 44: 'S', 45: 'SK', 46: 'SLO', 48: 'TR', 49: 'UA' };
  const PLACE = ['Start arbeidsdag', 'Slutt arbeidsdag', 'Start (manuelt)', 'Slutt (manuelt)', 'Start (antatt)', 'Slutt (antatt)', 'Start (GNSS)', 'Slutt (GNSS)'];
  const COND = { 1: 'Ute av virkeområdet: start', 2: 'Ute av virkeområdet: slutt', 3: 'Ferge/tog: start', 4: 'Ferge/tog: slutt' };
  const EVENTS = { 1: 'Ugyldig kort satt inn', 2: 'Kortkonflikt', 3: 'Tidsoverlapping', 4: 'Kjøring uten gyldig kort', 5: 'Kort satt inn under kjøring', 6: 'Forrige kortøkt ikke riktig avsluttet', 7: 'Fartsoverskridelse', 8: 'Strømbrudd', 9: 'Feil i bevegelsesdata', 10: 'Bevegelseskonflikt', 11: 'Tidskonflikt', 12: 'Kommunikasjonsfeil' };

  let drivers = new Map(), selected = null, period = 'alt', range = { from: '', to: '' }, current = null, isDemo = false, stored = false;
  let patterns = [];
  let show = 'alle', onlyHits = false, openSettings = false, allWeeks = false, allDays = false, allFerries = false, withYear = false;
  const { tid, dogn, forklar } = Tekst;
  const ORDER = ['MSI', 'VSI', 'SI', 'MI', 'OBS'];
  const options = { zone: 'Europe/Oslo', unknownAsRest: true, international: true, bus: false, homeward: true };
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
    if (!files.length || stored) return;
    if (isDemo) reset();
    $('messages').textContent = '';
    for (const f of files) {
      try { take(new Uint8Array(await f.arrayBuffer()), f.name); }
      catch (e) { message(`${f.name}: kunne ikke leses. ${e.message}`, true); }
    }
    render();
  }

  /* Portalen legger filene fra valgt mappe rett i siden. */
  function openStored() {
    const e = $('lagret');
    if (!e) return;
    for (const f of JSON.parse(e.textContent)) {
      try { take(Uint8Array.from(atob(f.data), c => c.charCodeAt(0)), f.navn); }
      catch (err) { message(`${f.navn}: kunne ikke leses. ${err.message}`, true); }
    }
    stored = true;
    $('empty').remove();
    render();
  }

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
    if (!stored) $('empty').hidden = has;
    $('report').hidden = !has;
    for (const id of ['csv', 'print']) $(id).hidden = !has;
    for (const id of ['pick', 'clear']) $(id).hidden = !has || stored;
    if (!has) { current = null; return; }
    const d = drivers.get(selected);
    const res = Regler.analyze(DDD.timeline(d), d.conditions, options);
    if (res.start === null) { current = null; $('report').innerHTML = controls(d, null) + '<section>Fant ingen kjøring eller hvile for denne føreren i filen.</section>'; return; }
    const [from, to] = limits(res);
    withYear = parts(from).getUTCFullYear() !== parts(to - 1).getUTCFullYear();
    const within = (a, b) => a < to && b > from;
    const violations = res.violations.filter(v => within(v.from, v.to));
    patterns = Monster.finn(res, violations, from, to, options.zone, options.unknownAsRest);
    if (show !== 'alle' && !violations.some(shown)) show = 'alle';
    const gaps = Regler.gaps(res.segs).filter(g => within(g.from, g.to));
    const ferries = Regler.ferries(d.conditions).filter(f => f.from < to && f.to >= from);
    const ext = res.extensions.filter(x => within(x.from, x.to));
    current = { d, res, violations, gaps, ferries, ext };
    const sum = t => res.segs.reduce((n, s) => n + (s.t === t ? Math.max(0, Math.min(to, s.e) - Math.max(from, s.s)) : 0), 0);

    $('report').innerHTML = controls(d, res, from, to) + jumpHtml(violations) + resultHtml(violations, sum, gaps, ferries, ext) + weeksHtml(res, within, gaps) + ferriesHtml(res, ferries) + daysHtml(res, from, to, violations, gaps, ferries, ext) +
      '<h2 class="more-title" id="s-mer">Flere detaljer</h2>' + restsHtml(res, within, gaps) + periodsHtml(res, within) + otherHtml(d, from, to) + notes();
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
      ${check('homeward', 'Tillat 1 eller 2 timer ekstra kjøring hjem til ukehvil', 'Inntil 1 time når ukehvilen er minst 24 t. Inntil 2 timer når den er minst 45 t og føreren tok 30 min pause rett før. Hvilen må starte innen 15 timer.')}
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

  /* Filteret er en alvorlighet (MSI), en regel (r0–r4) eller et mønster (m0, m1 …). */
  const shown = v => show === 'alle' || (show[0] === 'r' ? CHECKS[show[1]][2].includes(v.rule) : show[0] === 'm' ? !!patterns[show.slice(1)]?.treff.includes(v) : v.sev === show);

  const jumpHtml = list => `<nav class="jump no-print" aria-label="Gå til">${[['s-svar', 'Resultat'], patterns.length && ['s-monster', 'Mønster'], list.length && ['s-feil', 'Brudd'], ['s-uker', 'Uke for uke'], ['s-dager', 'Dag for dag'], ['s-ferge', 'Ferge'], ['s-mer', 'Detaljer']].filter(Boolean).map(([id, l]) => `<button data-jump="${id}">${l}</button>`).join('')}</nav>`;

  /* Merknad når flere brudd peker samme vei. Sier også fra når det ikke er noe tydelig mønster. */
  function patternHtml(list) {
    const n = list.filter(v => v.sev !== 'OBS').length;
    if (!n) return '';
    if (!patterns.length) return `<p class="msg note">${n < 3 ? 'Det er for få brudd til å se etter et mønster.' : 'Programmet fant ikke noe tydelig mønster i bruddene.'}</p>`;
    return `<section id="s-monster" class="note"><h2>${badge('M')}Merknad: mønster i bruddene</h2><ul class="patterns">${patterns.map((p, i) => `<li><h3>${p.tittel}</h3><p>${p.tekst}</p><p class="tip"><b>Forslag:</b> ${p.rad}</p><button class="no-print" data-show="m${i}" aria-pressed="${show === 'm' + i}">Vis ${p.treff.length === n ? 'bruddene' : 'disse ' + p.treff.length}</button></li>`).join('')}</ul><p class="notes">Merknaden bygger bare på bruddene i valgt periode, og den sier ikke hvorfor de skjer. Snakk med føreren før du konkluderer.</p></section>`;
  }

  /* Regel for regel: hva er i orden, og hva må sjekkes. */
  function checksHtml(list, gaps, ext) {
    return `<ul class="checks">${CHECKS.map(([name, t, rules, limit], i) => {
      const hits = list.filter(v => rules.includes(v.rule)), bad = hits.filter(v => v.sev !== 'OBS').length, rest = hits.length - bad;
      const text = [bad ? `${bad} brudd` : '', rest ? `${rest} må vurderes` : ''].filter(Boolean).join(', ') || (gaps.length ? 'Ingen funnet, men data mangler' : 'I orden'), free = ext.filter(x => rules.includes(x.rule)).length;
      const state = bad ? 'bad' : rest || gaps.length ? 'look' : 'good', mark = `<span class="mark">${state === 'good' ? icon('ok') : state === 'bad' ? '!' : '?'}</span>`;
      const inner = `${badge(t)}<span class="what"><b>${name}</b><small>${limit}</small></span><span class="state">${mark}<span class="txt">${text}${free ? `, ${free} unntak` : ''}</span></span>`;
      return `<li class="${state}">${hits.length ? `<button data-show="r${i}" aria-pressed="${show === 'r' + i}">${inner}</button>` : `<div>${inner}</div>`}</li>`;
    }).join('')}</ul>`;
  }

  /* Svaret først: hvor mange mulige brudd, og hva de er. */
  function resultHtml(list, sum, gaps, ferries, ext) {
    const obs = list.filter(v => v.sev === 'OBS').length, n = list.length - obs;
    const worst = list.filter(v => v.sev === 'MSI' || v.sev === 'VSI').length;
    const title = n ? `${n} ${n === 1 ? 'mulig' : 'mulige'} brudd` : 'Fant ingen brudd';
    const text = [n && worst ? (n === 1 ? 'Det regnes som svært alvorlig.' : `${worst} av dem regnes som svært ${worst === 1 ? 'alvorlig' : 'alvorlige'}.`) : '', obs ? `${obs} forhold må vurderes.` : '', ext.length ? `Ekstra kjøring hjem til ukehvil er godtatt ${ext.length === 1 ? 'én gang' : ext.length + ' ganger'}.` : '', !n && !obs ? (gaps.length ? 'Men deler av perioden mangler data og er ikke kontrollert.' : 'Kjøring, pauser og hvile er innenfor reglene som kontrolleres.') : ''].filter(Boolean).join(' ');
    const fact = (t, l, n, more = '') => `<div>${badge(t)}<dt>${l}</dt><dd>${n}${more ? `<small>${more}</small>` : ''}</dd></div>`;
    const unknown = sum('U'), asRest = options.unknownAsRest ? unknown : 0;
    const chip = (k, l, c) => `<button data-show="${k}" aria-pressed="${show === k}">${l} <b>${c}</b></button>`;
    const groups = ORDER.map(s => [s, list.filter(v => v.sev === s)]).filter(g => g[1].length);
    const chips = groups.length > 1 ? `<div class="chips no-print" role="group" aria-label="Vis brudd etter alvorlighet">${chip('alle', 'Alle', list.length)}${groups.map(([s, g]) => chip(s, SEV[s][0], g.length)).join('')}</div>` : '';
    return `<section id="s-svar" class="result ${n ? 'bad' : obs || gaps.length ? 'look' : 'good'}"><h2>${title}</h2>${text ? `<p>${text}</p>` : ''}${gapHtml(gaps)}
      ${checksHtml(list, gaps, ext)}</section>${patternHtml(list)}
      <section><h2>Tid i perioden</h2><dl class="facts">${fact('D', 'Kjøring', tid(sum('D')))}${fact('W', 'Annet arbeid', tid(sum('W')))}${fact('A', 'Tilgjengelighet', tid(sum('A')))}${fact('R', 'Pause/hvile', dogn(sum('R') + asRest), asRest ? `${dogn(asRest)} er ikke registrert, men regnet som hvile` : '')}${unknown && !asRest ? fact('U', 'Ikke registrert', dogn(unknown)) : ''}${fact('F', 'Ferge/tog', `${ferries.length} ${ferries.length === 1 ? 'tur' : 'turer'}`)}</dl></section>` +
      (list.length ? `<section id="s-feil"><h2>${n ? 'Hva er feil?' : 'Hva bør sjekkes?'}</h2>${chips}${show[0] === 'r' || show[0] === 'm' ? `<p class="only">Viser bare <b>${show[0] === 'm' ? patterns[show.slice(1)].tittel : CHECKS[show[1]][0].toLowerCase()}</b>. <button data-show="alle">Vis alle</button></p>` : ''}<div class="cards">${groups.flatMap(g => g[1])      .filter(shown).map(card).join('')}</div></section>` : '') + extensionsHtml(ext);
  }

  /* Art. 12: godtatt ekstra kjøring. Vises alltid, fordi sted og årsak ikke står i filen. */
  function extensionsHtml(ext) {
    if (!ext.length) return '';
    const back = x => (x.comp === 'funnet' ? `${tid(x.need)} ser ut til å være tatt igjen i hvilen fra ${fSpan(x.compAt)}.` : x.comp === 'mangler' ? `${tid(x.need)} er ikke tatt igjen. Fristen var ${fSpan(x.deadline)}.` : `${tid(x.need)} må tas igjen som ekstra hvile før ${fSpan(x.deadline)}.`);
    return `<section id="s-unntak" class="result good"><h3>Godtatt: ekstra kjøring hjem til ukehvil</h3><ul class="patterns">${ext.map(x => `<li><h3>${fLong(x.at)}</h3><p>Kjørte ${tid(x.value)} ${x.rule === 'ukentlig kjøretid' ? 'denne uken' : 'denne dagen'}, <b>${tid(x.extra)} over grensen</b> på ${tid(x.limit)}. Arbeidsdagen var ${tid(x.length)}, og ukehvilen etterpå var ${dogn(x.rest)}.</p><p class="tip">${back(x)}</p><button class="no-print" data-go="${x.at}">Se dagen</button></li>`).join('')}</ul>
      <p class="msg warn"><b>Sjekk selv:</b> Dette gjelder bare i unntakstilfeller, når føreren kjørte hjem eller til firmaet og det var trygt. Årsaken skal være skrevet for hånd på en utskrift fra fartsskriveren. Filen viser ikke dette.</p></section>`;
  }

  /* Lange hull regnes som hvile, og må derfor ikke se ut som godkjent tid. */
  const days = g => Math.floor((g.to - g.from) / DAY);
  const gapHtml = gaps => (gaps.length ? `<div class="msg warn"><b>Mangler data. ${gaps.length === 1 ? 'Denne perioden' : 'Disse periodene'} er ikke kontrollert:</b><ul>${gaps.map(g => `<li>${fDate(g.from)} – ${fDate(g.to)} (${days(g)} døgn)</li>`).join('')}</ul>Det kan være ferie eller annet fravær. Har føreren kjørt i perioden, mangler det en fil, for eksempel fra et gammelt førerkort.</div>` : '');

  function card(v) {
    const f = forklar(v, fSpan), t = v.at || v.from;
    return `<article class="card ${v.sev}"><div class="card-top">${badge(ruleIcon(v.rule))}${sev(v.sev)}</div><h3>${esc(f.tittel)}</h3><p class="when">${fLong(t)}${v.at ? ', grensen passert kl. ' + fTime(v.at) : ''}</p>
      <p>${esc(f.hva)}${f.avvik ? ` <b>${f.avvik}.</b>` : ''}</p>${v.unsure ? '<p class="muted">Noe av tiden mangler registrering. Sjekk mot andre opplysninger.</p>' : ''}${v.hint ? `<p class="muted">Kan ikke godtas som ekstra kjøring hjem: ${v.hint}.</p>` : ''}
      <div class="foot"><button class="no-print" data-go="${t}">Se dagen</button><details><summary>Hva er regelen?</summary><p>${esc(f.regel)}</p><p class="muted">${v.art} i forordning 561/2006</p></details></div></article>`;
  }

  function weeksHtml(res, within, gaps) {
    const inGap = w => gaps.some(g => g.from <= w.from && g.to >= w.to), touch = w => gaps.some(g => g.from < w.to && g.to > w.from);
    const rest = w => (inGap(w) ? 'Ingen data, ikke kontrollert' : touch(w) ? 'Mangler data i deler av uken, ukehvilen er usikker' : w.regular ? 'Lang ukehvil, minst 45 t' : w.reduced ? `Kort ukehvil, ${tid(w.reduced.rest)}` : w.uncertain || !w.complete ? 'Ukehvilen kan ikke avgjøres, filen mangler data' : 'Fant ingen ukehvil');
    const ok = w => !inGap(w) && !touch(w) && (w.regular || w.reduced);
    const meter = (v, max, l) => `<div class="meter${v > max ? ' over' : ''}"><span>${icon('D')}${l}</span><i aria-hidden="true"><b style="width:${Math.min(100, v / max * 100)}%"></b></i><span><strong>${tid(v)}</strong> av ${tid(max)}${v > max ? ', over grensen' : ''}</span></div>`;
    const rows = res.weeks.filter(w => within(w.from, w.to)).reverse().map(w => `<article class="week"><div><h3>Uke ${weekNo(w.from)}</h3><p class="muted">${fDay(w.from)} – ${fDay(w.to - 1)}${w.complete ? '' : '<br>Filen dekker bare deler av uken'}</p></div>
      <div>${meter(w.drive, 56 * 60, 'Kjøring')}${w.fortnight === undefined ? '' : meter(w.fortnight, 90 * 60, 'Med uken før')}</div><p class="wrest">${badge(ok(w) ? 'R' : 'U')}<span>${rest(w)}</span></p></article>`);
    return `<section id="s-uker"><h2>Uke for uke</h2>${(allWeeks ? rows : rows.slice(0, 6)).join('')}${!allWeeks && rows.length > 6 ? moreButton('weeks', rows.length, 'ukene') : ''}</section>`;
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
    return `<section id="s-ferge"><h2>${badge('F')}Ferge og tog</h2>${rows.length ? `<p class="muted">Turer føreren har registrert i fartsskriveren.</p>${table(['Dato', 'Start', 'Slutt', '>Varighet', 'Registrert om bord', 'Avbrutt hvil godtatt'], allFerries ? rows : rows.slice(0, 6))}${!allFerries && rows.length > 6 ? moreButton('ferries', rows.length, 'turene') : ''}` : '<p>Ingen ferge eller tog er registrert i perioden.</p>'}
      <p class="notes">Føreren må selv velge ferge/tog i fartsskriveren. Turer uten dette vises ikke her. Kortet har plass til et begrenset antall, så eldre turer kan mangle. Avbrutt hvil er bare lov når føreren har køye tilgjengelig, og det kan ikke filen vise.</p></section>`;
  }

  function daysHtml(res, from, to, violations, gaps, ferries, ext) {
    const out = [];
    let i = 0, hidden = 0;
    for (let a = Regler.dayStart(Math.max(from, res.start), options.zone); a < Math.min(to, res.end);) {
      const b = Regler.dayStart(a + DAY + 720, options.zone), len = b - a;
      while (i < res.segs.length && res.segs[i].e <= a) i++;
      let bars = '', ute = 0;
      const t = { D: 0, W: 0, A: 0 }, empty = gaps.some(g => g.from <= a && g.to >= b);
      for (let k = i; k < res.segs.length && res.segs[k].s < b; k++) {
        const s = res.segs[k], x = Math.max(a, s.s), y = Math.min(b, s.e);
        if (s.t === 'D' && s.ute) ute += y - x; else if (s.t in t) t[s.t] += y - x;
        const wide = (y - x) / len >= 0.015, sign = s.t === 'U' ? (options.unknownAsRest && !gaps.some(g => g.from < y && g.to > x) ? 'R' : 'U') : s.t;
        bars += `<span class="seg ${s.t}" style="left:${(x - a) / len * 100}%;width:${(y - x) / len * 100}%" data-tip="${label(s)}\n${fTime(s.s)}–${fTime(s.e)} (${tid(s.e - s.s)})">${wide ? icon(sign) : ''}</span>`;
      }
      const boats = ferries.filter(f => f.from < b && (f.to > a || f.from >= a));
      for (const f of boats) bars += `<span class="seg F" style="left:${(Math.max(a, f.from) - a) / len * 100}%;width:${Math.max(0, Math.min(b, f.to) - Math.max(a, f.from)) / len * 100}%" data-tip="Ferge/tog\n${ferryText(f)}"></span>`;
      const hits = violations.filter(v => { const t = v.at || v.from; return t >= a && t < b; });
      if (onlyHits && !hits.length) hidden++;
      else out.push(`<details class="day" data-from="${a}" data-to="${b}"><summary><span class="date">${weekday(a)}. ${fDay(a)}</span><span class="bar" aria-hidden="true">${bars}</span><span class="sum">${Object.keys(t).filter(k => t[k]).map(k => `<span class="amount ${k}" title="${NAMES[k]}">${icon(k)}<span class="sr">${NAMES[k]} </span>${tid(t[k])}</span>`).join('') || (ute ? '' : empty ? 'Ingen data' : 'Ingen arbeid')}${ute ? `<small>${tid(ute)} kjøring utenfor reglene</small>` : ''}${boats.length ? `<span class="amount F">${icon('F')}Ferge/tog</span>` : ''}</span><span class="hits">${hits.length ? `<span class="flag">${hits.length} å se på</span>` : ''}</span></summary>
        <div class="open">${boats.map(f => `<p><b>Ferge/tog</b> ${ferryText(f)}</p>`).join('')}${hits.map(v => `<p>${sev(v.sev)}: ${esc(forklar(v, fSpan).tittel)}</p>`).join('')}${ext.filter(x => x.at >= a && x.at < b).map(x => `<p><b>Godtatt:</b> ${tid(x.extra)} ekstra kjøring hjem til ukehvil</p>`).join('')}<div class="list"></div></div></details>`);
      a = b;
    }
    out.reverse();
    const total = out.length, cut = !allDays && !onlyHits && total > 31;
    if (cut) out.length = 28;
    const legend = Object.keys(NAMES).map(k => `<li>${badge(k)}<span><b>${NAMES[k]}</b><small>${HELP[k] || (options.unknownAsRest ? 'Kortet var ute. Regnes som hvile' : 'Kortet var ute')}</small></span></li>`).join('') + `<li>${badge('F')}<span><b>Ferge/tog</b><small>Strek øverst på linjen</small></span></li>`;
    const axis = '<div class="axis" aria-hidden="true"><span class="ticks">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => `<span>${pad(h)}</span>`).join('') + '</span></div>';
    const any = violations.length ? `<label class="check no-print"><input type="checkbox" data-hits${onlyHits ? ' checked' : ''}><span>Vis bare dager med noe å se på</span></label>` : '';
    return `<section id="s-dager"><h2>Dag for dag</h2><p class="muted">Hver linje er ett døgn fra kl. 00 til 24. Trykk på en dag for å se klokkeslettene.</p><ul class="legend" aria-label="Hva symbolene betyr">${legend}</ul>${any}<div class="days">${axis}${out.join('') || '<p class="muted">Ingen dager å vise i perioden.</p>'}</div>${cut ? moreButton('days', total, 'dagene') : ''}${hidden ? `<p class="muted">${hidden} ${hidden === 1 ? 'dag' : 'dager'} uten funn er skjult.</p>` : ''}</section>`;
  }

  const label = s => NAMES[s.t] + (s.ute ? ' (utenfor reglene)' : '') + (s.crew ? ' – to førere' : '') + (s.co ? ', medfører' : '') + (s.manual ? ' – lagt inn for hånd' : '');

  function dayList(el) {
    const a = +el.dataset.from, b = +el.dataset.to;
    const rows = current.res.segs.filter(s => s.e > a && s.s < b).map(s => `<tr><td class="when">${fTime(Math.max(a, s.s))}–${s.e >= b ? '24:00' : fTime(s.e)}</td><td class="act">${badge(s.t)}${label(s)}</td><td class="num">${tid(Math.min(b, s.e) - Math.max(a, s.s))}</td></tr>`);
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

  const notes = () => `<p class="notes">Resultatet er veiledende og ikke en juridisk avgjørelse. Programmet kontrollerer ikke arbeidstid, digitale signaturer, andre unntak ved uforutsette forhold (art. 12) eller nasjonale unntak.</p>`;
  function exportCsv() {
    if (!current) return;
    const cell = s => { s = String(s ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const { d, violations, gaps, ferries, ext } = current;
    const rows = [['Fører', 'Kortnummer', 'Alvorlighet', 'Regel', 'Hjemmel', 'Fra', 'Til', 'Registrert (t:min)', 'Krav (t:min)', 'Beskrivelse', 'Usikkert grunnlag']];
    for (const v of violations) rows.push([`${d.surname}, ${d.firstNames}`, d.cardNumber, SEV[v.sev][0], v.rule, v.art, fBoth(v.from), fBoth(v.to), v.sev === 'OBS' ? '' : dur(v.value), dur(v.limit), v.text, v.unsure ? 'ja' : '']);
    for (const p of patterns) rows.push([`${d.surname}, ${d.firstNames}`, d.cardNumber, 'Merknad', 'mønster', '', '', '', '', '', `${p.tittel}. ${p.tekst} ${p.rad}`, '']);
    for (const x of ext) rows.push([`${d.surname}, ${d.firstNames}`, d.cardNumber, 'Godtatt unntak', x.rule, 'Art. 12', fBoth(x.from), fBoth(x.to), dur(x.value), dur(x.limit), `${tid(x.extra)} ekstra kjøring hjem til ukehvil. Sted og årsak må sjekkes.`, '']);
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
  $('clear').onclick = () => { reset(); render(); };
  $('csv').onclick = exportCsv;
  $('print').onclick = () => window.print();
  addEventListener('beforeprint', () => document.querySelectorAll('[data-print]:not([open])').forEach(e => { e.open = true; e.dataset.print = 'lukk'; }));
  addEventListener('afterprint', () => document.querySelectorAll('[data-print="lukk"]').forEach(e => { e.open = false; e.dataset.print = ''; }));

  let depth = 0;
  addEventListener('dragenter', e => { e.preventDefault(); depth++; document.body.classList.add('dragging'); });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); openFiles(e.dataTransfer.files); });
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
    if (chip) {
      const rule = chip.closest('.checks, .patterns');
      show = rule && show === chip.dataset.show ? 'alle' : chip.dataset.show; render();
      if (rule && show !== 'alle') $('s-feil').scrollIntoView({ block: 'start' });
      document.querySelector(`[data-show="${show}"]`)?.focus({ preventScroll: true }); return;
    }
    const jump = e.target.closest('[data-jump]');
    if (jump) { $(jump.dataset.jump)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); return; }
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

  openStored();
})();
