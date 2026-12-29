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

  let drivers = new Map(), selected = null, range = { from: '', to: '' }, current = null, isDemo = false;
  const options = { zone: 'Europe/Oslo', unknownAsRest: true, international: false, bus: false };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const parts = t => new Date((t + Regler.offset(t, options.zone)) * 60000);
  const fDate = t => { const d = parts(t); return pad(d.getUTCDate()) + '.' + pad(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear(); };
  const fTime = t => { const d = parts(t); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
  const fBoth = t => (t ? fDate(t) + ' ' + fTime(t) : '–');
  const weekday = t => ['søn', 'man', 'tir', 'ons', 'tor', 'fre', 'lør'][parts(t).getUTCDay()];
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
      try { take(new Uint8Array(await f.arrayBuffer()), f.name); }
      catch (e) { message(`${f.name}: kunne ikke leses. ${e.message}`, true); }
    }
    render();
  }

  function take(bytes, name) {
    const p = DDD.parse(bytes);
    p.warnings.forEach(w => message(`${name}: ${w}`));
    if (!p.drivers.length) message(`${name}: ingen førerkort funnet i kjøretøyfilen.`);
    DDD.mergeInto(drivers, p);
    if (!drivers.has(selected)) selected = drivers.size ? [...drivers.keys()][0] : null;
  }

  function reset() { drivers = new Map(); selected = null; range = { from: '', to: '' }; isDemo = false; $('messages').textContent = ''; }

  function render() {
    const has = drivers.size > 0;
    $('empty').hidden = has; $('report').hidden = !has;
    for (const id of ['csv', 'print', 'clear']) $(id).hidden = !has;
    if (!has) { current = null; return; }
    const d = drivers.get(selected);
    const res = Regler.analyze(DDD.timeline(d), d.conditions, options);
    if (res.start === null) { current = null; $('report').innerHTML = controls(d, null) + '<section>Ingen aktiviteter å analysere for denne føreren.</section>'; return; }
    const from = range.from ? fromIso(range.from) : res.start;
    const to = range.to ? fromIso(range.to) + DAY : res.end;
    const within = (a, b) => a < to && b > from;
    const violations = res.violations.filter(v => within(v.from, v.to));
    current = { d, res, violations };
    const sum = t => res.segs.reduce((n, s) => n + (s.t === t ? Math.max(0, Math.min(to, s.e) - Math.max(from, s.s)) : 0), 0);
    const count = violations.filter(v => v.sev !== 'OBS').length, obs = violations.length - count;
    const tile = (v, l) => `<div class="tile"><strong>${v}</strong><span>${l}</span></div>`;

    $('report').innerHTML = controls(d, res) +
      `<div class="tiles">${tile(count, 'mulige brudd')}${tile(obs, 'forhold å vurdere')}${tile(dur(sum('D')), 'kjøring (t:min)')}${tile(dur(sum('W')), 'annet arbeid (t:min)')}${tile(dur(sum('A')), 'tilgjengelighet (t:min)')}</div>` +
      violationsHtml(violations) + weeksHtml(res, within) + daysHtml(d, res, from, to, violations) + periodsHtml(res, within) + restsHtml(res, within) + otherHtml(d, from, to) + notes();
  }

  function controls(d, res) {
    const opts = [...drivers].map(([k, x]) => `<option value="${esc(k)}"${k === selected ? ' selected' : ''}>${esc((x.surname || '') + ', ' + (x.firstNames || ''))}</option>`).join('');
    const check = (k, l) => `<label class="check"><input type="checkbox" data-opt="${k}"${options[k] ? ' checked' : ''}>${l}</label>`;
    return `<section><div class="who"><b>${esc(d.firstNames)} ${esc(d.surname)}</b>${isDemo ? '<b>EKSEMPELDATA</b>' : ''}<span>Kort ${esc((NATION[d.nation] || '') + ' ' + (d.cardNumber || ''))}</span>` +
      (d.expires ? `<span>Utløper ${fDate(d.expires)}</span>` : '') + (res ? `<span>Data ${fBoth(res.start)} – ${fBoth(res.end)}</span>` : '') + `</div>
      <div class="controls no-print">
      <label>Fører<select data-ctl="driver">${opts}</select></label>
      <label>Fra<input type="date" data-ctl="from" value="${range.from || (res ? iso(res.start) : '')}"></label>
      <label>Til<input type="date" data-ctl="to" value="${range.to || (res ? iso(res.end - 1) : '')}"></label>
      <label>Tid<select data-ctl="zone"><option value="Europe/Oslo"${options.zone !== 'UTC' ? ' selected' : ''}>Norsk tid</option><option value="UTC"${options.zone === 'UTC' ? ' selected' : ''}>UTC</option></select></label>
      ${check('unknownAsRest', 'Regn tid uten registrering som hvile')}${check('international', 'Internasjonal godstransport')}${check('bus', 'Leilighetsvis turbuss (15 + 15 min pause)')}
      </div></section>`;
  }

  function violationsHtml(list) {
    const rows = list.map(v => `<tr><td>${sev(v.sev)}</td><td class="when">${fBoth(v.from)}<br><small>til ${fBoth(v.to)}</small></td><td><button class="link" data-go="${v.at || v.from}">${esc(v.text)}</button>${v.unsure ? '<br><small>Bygger på tid uten registrering. Kontroller mot andre opplysninger.</small>' : ''}</td><td class="num">${v.sev === 'OBS' ? '–' : dur(v.value)}</td><td class="num">${dur(v.limit)}</td><td class="when">${v.art}</td></tr>`);
    return `<section><h2>Mulige brudd</h2>${rows.length ? table(['Alvorlighet', 'Tidsrom', 'Forhold', '>Registrert', '>Krav', 'Hjemmel'], rows) : '<p>Fant ingen brudd i perioden.</p>'}</section>`;
  }

  function weeksHtml(res, within) {
    const rest = w => (w.regular ? 'Normal' : w.reduced ? 'Redusert ' + dur(w.reduced.rest) : w.uncertain || !w.complete ? 'Ufullstendige data' : 'Ingen');
    const rows = res.weeks.filter(w => within(w.from, w.to)).map(w => `<tr><td>Uke ${weekNo(w.from)}${w.complete ? '' : ' <small>(delvis)</small>'}</td><td class="when">${fDate(w.from)} – ${fDate(w.to - 1)}</td><td class="num">${dur(w.drive)}</td><td class="num">${dur(w.fortnight)}</td><td class="num">${dur(w.work)}</td><td class="num">${dur(w.avail)}</td><td>${rest(w)}</td></tr>`);
    return `<section><h2>Uker</h2>${table(['Uke', 'Dato', '>Kjøring (maks 56:00)', '>To uker (maks 90:00)', '>Annet arbeid', '>Tilgjengelighet', 'Ukehvil'], rows)}</section>`;
  }

  function daysHtml(d, res, from, to, violations) {
    const out = [];
    let i = 0;
    for (let a = Regler.dayStart(Math.max(from, res.start), options.zone); a < Math.min(to, res.end);) {
      const b = Regler.dayStart(a + DAY + 720, options.zone), len = b - a;
      while (i < res.segs.length && res.segs[i].e <= a) i++;
      let bars = '', drive = 0;
      for (let k = i; k < res.segs.length && res.segs[k].s < b; k++) {
        const s = res.segs[k], x = Math.max(a, s.s), y = Math.min(b, s.e);
        if (s.t === 'D' && !s.ute) drive += y - x;
        bars += `<span class="seg ${s.t}" style="left:${(x - a) / len * 100}%;width:${(y - x) / len * 100}%" data-tip="${label(s)}\n${fTime(s.s)}–${fTime(s.e)} (${dur(s.e - s.s)})"></span>`;
      }
      const hits = violations.filter(v => { const t = v.at || v.from; return t >= a && t < b; });
      out.push(`<details class="day" data-from="${a}" data-to="${b}"><summary><span>${weekday(a)} ${fDate(a)}</span><span class="bar" role="img" aria-label="Kjøring ${dur(drive)}. Åpne for liste.">${bars}</span><span>Kjøring ${dur(drive)}</span><span class="badges">${[...new Set(hits.map(v => v.sev))].map(s => sev(s, false)).join('')}</span></summary><div class="list"></div></details>`);
      a = b;
    }
    out.reverse();
    const legend = Object.keys(NAMES).map(k => `<span><i class="${k}"></i>${NAMES[k]}</span>`).join('');
    const axis = '<div class="axis"><span></span><span class="ticks">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => `<span>${pad(h)}</span>`).join('') + '</span></div>';
    return `<section><h2>Døgn</h2><div class="legend">${legend}</div><div class="days">${axis}${out.join('')}</div></section>`;
  }

  const label = s => NAMES[s.t] + (s.ute ? ' (ute av virkeområdet)' : '') + (s.crew ? ' – to førere' : '') + (s.co ? ', medfører' : '') + (s.manual ? ' – manuelt registrert' : '');

  function dayList(el) {
    const a = +el.dataset.from, b = +el.dataset.to;
    const rows = current.res.segs.filter(s => s.e > a && s.s < b).map(s => `<tr><td class="when">${s.s < a ? '← ' : ''}${fTime(Math.max(a, s.s))}–${s.e >= b ? '24:00' : fTime(s.e)}</td><td>${label(s)}</td><td class="num">${dur(Math.min(b, s.e) - Math.max(a, s.s))}</td></tr>`);
    el.querySelector('.list').innerHTML = table(['Tid', 'Aktivitet', '>Varighet'], rows);
  }

  function periodsHtml(res, within) {
    const kind = { normal: 'Normal', redusert: 'Redusert', delt: 'Delt (3 + 9)', ukehvil: 'Går over i ukehvil', 'for kort': 'For kort' };
    const rows = res.periods.filter(p => within(p.from, p.to)).map(p => `<tr><td class="when">${fBoth(p.from)}</td><td class="when">${p.open ? 'Ikke avsluttet' : fBoth(p.to)}</td><td class="num">${dur(p.drive)}${p.extended ? ' *' : ''}</td><td class="num">${dur(p.work)}</td><td class="num">${dur(p.rest)}</td><td class="num">${dur(p.inWindow)}</td><td>${kind[p.restKind] || 'Ikke vurdert'}</td><td>${p.crew ? 'Ja' : ''}</td></tr>`);
    return `<section><details class="more"><summary>Daglige arbeidsperioder og døgnhvil</summary>${table(['Start', 'Slutt', '>Kjøring', '>Annet arbeid', '>Hvil etterpå', '>Hvil innen fristen', 'Døgnhvil', 'To førere'], rows)}<p class="notes">* Over 9 timer; bruker en av ukens to utvidelser.</p></details></section>`;
  }

  function restsHtml(res, within) {
    const comp = r => (r.comp === 'funnet' ? `${dur(r.need)} – mulig kompensasjon fra ${fBoth(r.compAt)}` : r.comp ? `${dur(r.need)} – ${r.comp}, frist ${fBoth(r.deadline)}` : '');
    const rows = res.weeklyRests.filter(r => within(r.from, r.to)).map(r => `<tr><td class="when">${fBoth(r.from)}</td><td class="when">${fBoth(r.to)}</td><td class="num">${dur(r.rest)}</td><td>${r.regular ? 'Normal' : r.truncated ? 'Avkortet av dataene' : 'Redusert'}</td><td>${comp(r)}</td></tr>`);
    return `<section><details class="more" open><summary>Ukehviler og kompensasjon</summary>${table(['Fra', 'Til', '>Varighet', 'Type', 'Kompensasjon'], rows)}</details></section>`;
  }

  function otherHtml(d, from, to) {
    const on = t => t >= from && t < to;
    const veh = d.vehicles.filter(v => v.first < to && (v.last || v.first) >= from).map(v => `<tr><td>${esc(reg(v.reg))}</td><td class="when">${fBoth(v.first)}</td><td class="when">${fBoth(v.last)}</td><td class="num">${v.odoBegin !== null && v.odoEnd !== null && v.odoEnd >= v.odoBegin ? v.odoEnd - v.odoBegin : '–'}</td></tr>`);
    const pl = [...d.places.map(p => ({ t: p.time, x: PLACE[p.type] || 'Type ' + p.type, c: NATION[p.country] || '' })), ...d.conditions.map(c => ({ t: c.time, x: COND[c.type] || 'Type ' + c.type, c: '' }))]
      .filter(p => on(p.t)).sort((a, b) => a.t - b.t).map(p => `<tr><td class="when">${fBoth(p.t)}</td><td>${esc(p.x)}</td><td>${p.c}</td></tr>`);
    const ev = d.events.filter(e => on(e.begin)).map(e => `<tr><td class="when">${fBoth(e.begin)}</td><td class="when">${fBoth(e.end)}</td><td>${e.kind}</td><td>${esc(EVENTS[e.code] || 'Kode 0x' + e.code.toString(16).padStart(2, '0'))}</td><td>${esc(reg(e.reg))}</td></tr>`);
    const box = (t, h) => `<section><details class="more"><summary>${t}</summary>${h}</details></section>`;
    return box('Kjøretøy', table(['Kjennemerke', 'Fra', 'Til', '>Km'], veh)) + box('Steder, ferge og ute av virkeområdet', table(['Tid', 'Registrering', 'Land'], pl)) + box('Hendelser og feil', table(['Fra', 'Til', 'Type', 'Beskrivelse', 'Kjøretøy'], ev));
  }

  const notes = () => `<p class="notes">Resultatet er veiledende og er ikke en juridisk avgjørelse. Digitale signaturer i filene kontrolleres ikke. Unntak etter art. 12 og nasjonale unntak vurderes ikke automatisk, og arbeidstidsreglene kontrolleres ikke.</p>`;

  function exportCsv() {
    if (!current) return;
    const cell = s => { s = String(s ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const { d, violations } = current;
    const rows = [['Fører', 'Kortnummer', 'Alvorlighet', 'Regel', 'Hjemmel', 'Fra', 'Til', 'Registrert (t:min)', 'Krav (t:min)', 'Beskrivelse', 'Usikkert grunnlag']];
    for (const v of violations) rows.push([`${d.surname}, ${d.firstNames}`, d.cardNumber, SEV[v.sev][0], v.rule, v.art, fBoth(v.from), fBoth(v.to), v.sev === 'OBS' ? '' : dur(v.value), dur(v.limit), v.text, v.unsure ? 'ja' : '']);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv' }));
    a.download = 'kjore-og-hviletid.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  $('pick').onclick = () => $('file').click();
  $('file').onchange = e => { openFiles(e.target.files).then(() => { e.target.value = ''; }); };
  $('demo').onclick = () => { reset(); take(Demo.demoFile(), 'Eksempel'); isDemo = true; render(); };
  $('clear').onclick = () => { reset(); render(); };
  $('csv').onclick = exportCsv;
  $('print').onclick = () => window.print();

  let depth = 0;
  addEventListener('dragenter', e => { e.preventDefault(); depth++; document.body.classList.add('dragging'); });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); openFiles(e.dataTransfer.files); });

  $('report').addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.opt) options[t.dataset.opt] = t.checked;
    else if (t.dataset.ctl === 'driver') { selected = t.value; range = { from: '', to: '' }; }
    else if (t.dataset.ctl === 'zone') options.zone = t.value;
    else if (t.dataset.ctl) range[t.dataset.ctl] = t.value;
    else return;
    render();
  });
  $('report').addEventListener('click', e => {
    const b = e.target.closest('[data-go]');
    if (!b) return;
    const all = [...document.querySelectorAll('.day')], t = +b.dataset.go;
    const el = all.find(x => t >= +x.dataset.from && t < +x.dataset.to) || all[all.length - 1];
    all.forEach(x => x.classList.toggle('hit', x === el));
    el.open = true; el.scrollIntoView({ block: 'center' });
  });
  $('report').addEventListener('toggle', e => { if (e.target.classList.contains('day') && e.target.open) dayList(e.target); }, true);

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
