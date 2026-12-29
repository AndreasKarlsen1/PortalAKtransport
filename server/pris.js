'use strict';
// Regnestykkene for prising. Brukes både av siden i nettleseren og av testene.
(function () {
  const tall = x => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : 0; };
  const medMva = pris => { const mva = Math.round(pris * 0.25); return { pris, mva, medMva: pris + mva }; };
  // Hver linje rundes til hele kroner, så linjene alltid summerer til prisen.
  function regnPris(tur, satser) {
    const sjafor = Math.round(tall(tur.dogn) * tall(satser.dogn));
    const bil = Math.round(tall(tur.km) * tall(satser.km));
    const bom = Math.round(tall(tur.bom));
    const farlig = Math.round(Math.floor(tall(tur.avsendere)) * tall(satser.farlig));
    const kostnad = sjafor + bil + bom + farlig;
    const pris = Math.round(kostnad / (1 - Math.min(tall(satser.fortjeneste), 90) / 100));
    return { sjafor, bil, bom, farlig, kostnad, fortjeneste: pris - kostnad, ...medMva(pris) };
  }
  // Varebil: minstepris som dekker et antall timer, deretter pris per ekstra time.
  function regnVarebil(tur, satser) {
    const minste = Math.round(tall(satser.vmin));
    const ekstra = Math.round(Math.max(0, tall(tur.timer) + tall(tur.venting) - tall(satser.vtimer)) * tall(satser.vtime));
    const bil = Math.round(tall(tur.km) * tall(satser.vkm));
    const bom = Math.round(tall(tur.bom));
    const tillegg = Math.round(tall(tur.tillegg));
    const pris = minste + ekstra + bil + bom + tillegg;
    return { minste, ekstra, bil, bom, tillegg, ...medMva(pris), perKm: tall(tur.km) ? Math.round(pris / tall(tur.km) * 100) / 100 : null };
  }
  // Bommer i kjørerekkefølge. tur og retur er '', 'vanlig' eller 'rush'.
  // Med timesregel betales bare den første bommen i samme gruppe hver vei.
  function regnBom(valgte, autopass) {
    const linjer = valgte.map(() => ({ tur: 0, retur: 0 }));
    for (const vei of ['tur', 'retur']) {
      const betalt = new Set(), rekke = valgte.map((v, i) => i);
      if (vei === 'retur') rekke.reverse();
      for (const i of rekke) {
        const { bom } = valgte[i], naar = valgte[i][vei];
        if (!naar || (bom.gruppe && betalt.has(bom.gruppe))) continue;
        if (bom.gruppe) betalt.add(bom.gruppe);
        const pris = naar === 'rush' && bom.rush ? bom.rush : bom.pris;
        linjer[i][vei] = Math.round(pris * (autopass && bom.rabatt ? 80 : 100)) / 100;
      }
    }
    return { linjer, sum: Math.round(linjer.reduce((n, l) => n + l.tur + l.retur, 0) * 100) / 100 };
  }
  // «E39», «E 39» og «e39» er samme vei. Treff i navnet på bommen kommer først.
  const forenkle = s => s.toLowerCase().replace(/(^|[^a-zæøå])(e|rv|fv|kv)\.?\s*(?=\d)/g, '$1$2');
  function sokBom(bommer, tekst) {
    const ord = forenkle(tekst).split(/\s+/).filter(Boolean), har = s => { const x = forenkle(s); return ord.every(o => x.includes(o)); };
    if (!ord.length) return [];
    const funn = bommer.filter(b => har(b.navn + ' ' + b.anlegg));
    return [...funn.filter(b => har(b.navn)), ...funn.filter(b => !har(b.navn))];
  }
  if (typeof module !== 'undefined') { module.exports = { regnPris, regnVarebil, regnBom, sokBom }; return; }

  const skjema = document.getElementById('tur');
  const regn = skjema.dataset.type === 'varebil' ? regnVarebil : regnPris;
  function vis() {
    const tur = {};
    for (const felt of skjema.querySelectorAll('input')) tur[felt.id] = felt.value;
    const r = regn(tur, skjema.dataset);
    for (const ut of document.querySelectorAll('[data-ut]')) {
      const n = r[ut.dataset.ut];
      ut.textContent = n === null ? '–' : n.toLocaleString('nb-NO') + ' kr';
    }
  }
  skjema.addEventListener('input', vis);
  skjema.addEventListener('submit', e => e.preventDefault());
  vis();

  // Bomvelger: søk i listen fra Statens vegvesen og legg til bommene på turen.
  if (document.getElementById('bommer')) bomvelger();
  function bomvelger() {
    const f = id => document.getElementById(id), kr = n => n.toLocaleString('nb-NO') + ' kr';
    const lag = (tag, egenskaper, ...barn) => { const e = Object.assign(document.createElement(tag), egenskaper); e.append(...barn); return e; };
    const sok = f('bomsok'), treff = f('bomtreff'), valgt = f('bomvalgt'), melding = f('bomstatus');
    let bommer = [];
    const valgte = [];
    function oppdater() {
      const r = regnBom(valgte, f('autopass').checked);
      valgte.forEach((v, i) => {
        const l = r.linjer[i], gratis = ['tur', 'retur'].some(vei => v[vei] && !l[vei]);
        v.ut.textContent = kr(l.tur + l.retur) + (gratis ? ' (timesregel: betalt i en annen bom)' : '');
      });
      const ferge = tall(f('bomferge').value), sum = Math.round((r.sum + ferge) * 100) / 100;
      f('bom').value = sum;
      melding.textContent = `Bom ${kr(r.sum)} + ferge ${kr(ferge)} = ${kr(sum)}. Summen er lagt inn i prisen.`;
      vis();
    }
    function leggTil(bom) {
      const v = { bom, tur: 'vanlig', retur: bom.enveis ? '' : 'vanlig', ut: lag('strong', {}) };
      const velg = (vei, navn) => {
        const s = lag('select', {}, lag('option', { value: '', textContent: 'Nei' }), lag('option', { value: 'vanlig', textContent: bom.rush ? 'Ja, utenom rushtid' : 'Ja' }));
        if (bom.rush) s.append(lag('option', { value: 'rush', textContent: 'Ja, i rushtid' }));
        s.value = v[vei];
        s.addEventListener('change', () => { v[vei] = s.value; oppdater(); });
        return lag('label', {}, navn, s);
      };
      const fjern = lag('button', { type: 'button', textContent: 'Fjern' });
      fjern.setAttribute('aria-label', 'Fjern ' + bom.navn);
      const notater = [
        bom.enveis && 'Tar betalt i bare én retning. Legg også til bommen du passerer på vei hjem.',
        bom.rush && `Rushtid: ${kr(bom.rush)}${bom.rushtid ? ', kl. ' + bom.rushtid : ''}.`,
        bom.rushMangler && 'Rushtidspris mangler hos Vegvesenet. Kontroller prisen hvis du kjører i rushtiden.',
        bom.flerePriser && 'Ligger inne med flere priser. Den høyeste er brukt.',
        !bom.rabatt && 'Privat vei: ingen AutoPASS-rabatt.'
      ].filter(Boolean).join(' ');
      const rad = lag('li', {}, lag('div', { className: 'bomnavn' }, lag('span', {}, bom.navn), fjern),
        lag('div', { className: 'row' }, velg('tur', 'Tur'), velg('retur', 'Retur')), v.ut, lag('p', { className: 'muted', textContent: notater }));
      fjern.addEventListener('click', () => { valgte.splice(valgte.indexOf(v), 1); rad.remove(); oppdater(); sok.focus(); });
      valgte.push(v); valgt.append(rad);
      sok.value = ''; treff.textContent = ''; sok.focus();
      oppdater();
    }
    function let_() {
      treff.textContent = '';
      if (!sok.value.trim()) return;
      const funn = sokBom(bommer, sok.value).filter(b => !valgte.some(v => v.bom === b));
      for (const b of funn.slice(0, 8)) {
        const knapp = lag('button', { type: 'button' }, lag('span', {}, b.navn, lag('small', { className: 'muted', textContent: b.anlegg })), lag('span', { textContent: kr(b.pris) }));
        knapp.addEventListener('click', () => leggTil(b));
        treff.append(lag('li', {}, knapp));
      }
      if (!funn.length) treff.append(lag('li', { textContent: 'Ingen treff. Prøv veinummer, sted eller navnet på bompengeanlegget.' }));
      else if (funn.length > 8) treff.append(lag('li', { textContent: `${funn.length - 8} til. Skriv mer for å snevre inn.` }));
    }
    sok.addEventListener('input', let_);
    f('bomferge').addEventListener('input', oppdater);
    f('autopass').addEventListener('change', () => { if (valgte.length) oppdater(); });
    async function hentBommer() {
      melding.textContent = 'Henter bompriser …';
      let svar;
      try {
        const r = await fetch('/prising/bommer');
        svar = r.headers.get('content-type')?.includes('json') ? await r.json() : { feil: 'Du er logget ut. Last inn siden på nytt.' };
      } catch { svar = { feil: 'Får ikke kontakt med portalen. Last inn siden på nytt.' }; }
      if (svar.feil) { melding.textContent = svar.feil; return; }
      bommer = svar.bommer; sok.disabled = false;
      melding.textContent = `${bommer.length} bommer, hentet ${new Date(svar.hentet).toLocaleDateString('nb-NO')}.`;
      let_();
    }
    hentBommer();
  }

  // Henter km, tid, bom og ferge når stedene er fylt ut.
  const rute = document.getElementById('rute');
  if (!rute) return;
  const felt = id => document.getElementById(id), status = felt('rutestatus'), liste = felt('punkter');
  const naa = new Date();
  felt('avreise').value = new Date(naa - naa.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  let sist = '';
  async function hent() {
    if (!felt('fra').value.trim() || !felt('til').value.trim()) return;
    const sporring = new URLSearchParams({ fra: felt('fra').value, til: felt('til').value, retur: felt('retur').checked ? '1' : '0',
      avreise: felt('avreise').value, drivstoff: felt('drivstoff').value, lengde: felt('lengde').value }).toString();
    if (sporring === sist) return;
    sist = sporring;
    status.textContent = 'Henter rute, bom og ferge …';
    liste.textContent = '';
    let svar;
    try {
      const r = await fetch('/prising/rute', { method: 'POST', body: new URLSearchParams(sporring) });
      svar = r.headers.get('content-type')?.includes('json') ? await r.json() : { feil: 'Du er logget ut. Last inn siden på nytt.' };
    } catch { svar = { feil: 'Får ikke kontakt med portalen. Prøv igjen.' }; }
    if (sporring !== sist) return; // noe nyere er skrevet inn
    if (svar.feil) { sist = ''; status.textContent = svar.feil + ' Tallene under er ikke oppdatert.'; return; }
    felt('km').value = svar.km;
    felt('timer').value = Math.ceil(svar.minutter / 30) / 2;
    felt('bom').value = svar.bom;
    vis();
    status.textContent = `${svar.fra} – ${svar.til}${svar.retur ? ', tur/retur' : ''}: ${svar.km} km, ${Math.floor(svar.minutter / 60)} t ${svar.minutter % 60} min, bom og ferge ${svar.bom.toLocaleString('nb-NO')} kr.`;
    for (const p of svar.punkter) {
      const li = document.createElement('li');
      li.textContent = `${p.name}: ${p.price.toLocaleString('nb-NO')} kr`;
      liste.append(li);
    }
  }
  rute.addEventListener('change', hent);
  felt('hent').addEventListener('click', hent);
})();
