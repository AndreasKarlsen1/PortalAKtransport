'use strict';
// Regnestykket for prising. Brukes både av siden i nettleseren og av testene.
(function () {
  function regnPris(tur, satser) {
    const tall = x => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : 0; };
    // Hver linje rundes til hele kroner, så linjene alltid summerer til prisen.
    const sjafor = Math.round(tall(tur.dogn) * tall(satser.dogn));
    const bil = Math.round(tall(tur.km) * tall(satser.km));
    const bom = Math.round(tall(tur.bom));
    const farlig = Math.round(Math.floor(tall(tur.avsendere)) * tall(satser.farlig));
    const kostnad = sjafor + bil + bom + farlig;
    const pris = Math.round(kostnad / (1 - Math.min(tall(satser.fortjeneste), 90) / 100));
    const mva = Math.round(pris * 0.25);
    return { sjafor, bil, bom, farlig, kostnad, fortjeneste: pris - kostnad, pris, mva, medMva: pris + mva };
  }
  if (typeof module !== 'undefined') { module.exports = { regnPris }; return; }

  const skjema = document.getElementById('tur');
  const kr = n => n.toLocaleString('nb-NO') + ' kr';
  function vis() {
    const felt = id => document.getElementById(id).value;
    const r = regnPris({ dogn: felt('dogn'), km: felt('km'), bom: felt('bom'), avsendere: felt('avsendere') }, skjema.dataset);
    for (const id of ['sjafor', 'bil', 'bomsum', 'farlig', 'fortjeneste', 'pris', 'mva', 'medMva'])
      document.getElementById('ut-' + id).textContent = kr(id === 'bomsum' ? r.bom : r[id]);
  }
  skjema.addEventListener('input', vis);
  skjema.addEventListener('submit', e => e.preventDefault());
  vis();
})();
