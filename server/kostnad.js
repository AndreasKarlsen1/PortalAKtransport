'use strict';
// Regner ut hva en lastebil koster per måned og per kilometer. Alle beløp er uten mva.
const FAST = { leasing: 'Leasing, lån eller verditap', tralle: 'Tralle', forsikring: 'Forsikring', avgifter: 'Avgifter', annet: 'Parkering, GPS og annet' };
const KALKYLE = {
  ...Object.fromEntries(Object.entries(FAST).map(([k, l]) => [k, l + ', kr per måned'])),
  km: 'Kilometer per måned', forbruk: 'Diesel, liter per mil', dieselpris: 'Diesel, kr per liter', dekk: 'Dekk, kr per km', service: 'Service og reparasjoner, kr per km',
  bom: 'Bom og ferge, kr per måned', sjafor: 'Lønn, kr per måned (med feriepenger og arbeidsgiveravgift)', diett: 'Diett, kr per måned'
};
// Beløpene som er like store hver måned, med korte navn til tabellen per km.
const FASTE_BELOP = { leasing: 'Leasing', tralle: 'Tralle', forsikring: 'Forsikring', avgifter: 'Avgifter', annet: 'Annet', bom: 'Bom og ferge', sjafor: 'Lønn', diett: 'Diett' };
const MANED = { km: 'Kilometer kjørt', diesel: 'Diesel og AdBlue, kr', verksted: 'Dekk, service og reparasjoner, kr', bom: 'Bom og ferge, kr' };
const MAKS = 10_000_000;

// «18 500,50» → 18500.5. Tomt felt er 0, ugyldig tekst er null.
function lesTall(s) {
  const t = String(s ?? '').replace(/\s/g, '').replace(',', '.');
  if (!t) return 0;
  return /^\d+(\.\d+)?$/.test(t) && Number(t) <= MAKS ? Number(t) : null;
}

function lesReg(s) {
  const r = String(s ?? '').normalize('NFC').toUpperCase().replace(/\s+/g, ' ').trim();
  return /^[A-ZÆØÅ0-9 -]{2,15}$/.test(r) && /\d/.test(r) ? r.replace(/^([A-ZÆØÅ]{2}) ?(\d{4,5})$/, '$1 $2') : null;
}

const per = (kr, km) => (km > 0 ? kr / km : null);
const fast = v => Object.keys(FAST).reduce((n, k) => n + (v[k] || 0), 0);

const forer = v => (v.sjafor || 0) + (v.diett || 0);

// De faste beløpene per måned, summen, og hva summen blir per km når bilen kjører kmIAret i året.
function fasteBelop(v, kmIAret) {
  const deler = Object.fromEntries(Object.keys(FASTE_BELOP).filter(k => v[k]).map(k => [k, v[k]])), sum = Object.values(deler).reduce((a, b) => a + b, 0);
  return { deler, sum, perKm: per(sum * 12, kmIAret) };
}

function regnKalkyle(v) {
  const km = v.km || 0, f = fast(v), diesel = km / 10 * (v.forbruk || 0) * (v.dieselpris || 0), dekk = km * (v.dekk || 0), service = km * (v.service || 0), bom = v.bom || 0, sjafor = forer(v);
  const drift = f + diesel + dekk + service, bil = drift + bom, sum = bil + sjafor;
  return { fast: f, diesel, dekk, service, bom, bil, sjafor, sum, bilPerKm: per(bil, km), sumPerKm: per(sum, km), driftPerKm: per(drift, km) };
}

function regnManed(m) {
  const bil = m.fast + m.diesel + m.verksted + m.bom, sum = bil + m.sjafor;
  return { bil, sum, bilPerKm: per(bil, m.km), sumPerKm: per(sum, m.km) };
}

module.exports = { FAST, KALKYLE, FASTE_BELOP, MANED, lesTall, lesReg, fast, forer, fasteBelop, regnKalkyle, regnManed };
