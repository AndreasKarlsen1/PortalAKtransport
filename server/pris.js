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
  if (typeof module !== 'undefined') { module.exports = { regnPris, regnVarebil }; return; }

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
