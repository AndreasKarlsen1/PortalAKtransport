'use strict';
// Leser kjøpsrapporter for drivstoffkort (Excel): hver fylling og veiavgift med dato, kort, bil, liter og beløp uten mva.
const zlib = require('node:zlib');

const feil = tekst => Object.assign(new Error(tekst), { visible: true });
const MAKS_DEL = 30_000_000;

// Finner filene i en zip ut fra innholdslisten bakerst.
function zipDeler(b) {
  let slutt = b.length - 22;
  const stopp = Math.max(0, slutt - 65_535);
  while (slutt >= stopp && b.readUInt32LE(slutt) !== 0x06054b50) slutt--;
  if (slutt < stopp) throw feil('Filen er ikke en Excel-fil (.xlsx).');
  const deler = new Map();
  for (let i = 0, p = b.readUInt32LE(slutt + 16); i < b.readUInt16LE(slutt + 10); i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw feil('Filen er skadet.');
    const navn = b.toString('utf8', p + 46, p + 46 + b.readUInt16LE(p + 28));
    deler.set(navn, { metode: b.readUInt16LE(p + 10), pakket: b.readUInt32LE(p + 20), start: b.readUInt32LE(p + 42) });
    p += 46 + b.readUInt16LE(p + 28) + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return navn => {
    const d = deler.get(navn) || (navn instanceof RegExp && deler.get([...deler.keys()].filter(k => navn.test(k)).sort()[0]));
    if (!d) return '';
    const fra = d.start + 30 + b.readUInt16LE(d.start + 26) + b.readUInt16LE(d.start + 28), rå = b.subarray(fra, fra + d.pakket);
    return (d.metode === 8 ? zlib.inflateRawSync(rå, { maxOutputLength: MAKS_DEL }) : rå).toString('utf8');
  };
}

const xmlTekst = s => s.replace(/<[^>]*>/g, '').replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, k) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[k] ?? String.fromCodePoint(/^#x/i.test(k) ? parseInt(k.slice(2), 16) : Number(k.slice(1))));

// Radene i det første arket, som lister med { kolonne: tekst }.
function lesArk(fil) {
  let del;
  try {
    const hent = zipDeler(fil);
    del = { felles: hent('xl/sharedStrings.xml'), ark: hent(/^xl\/worksheets\/[^/]+\.xml$/) };
  } catch (e) { throw e.visible ? e : feil('Filen er ikke en Excel-fil (.xlsx).'); }
  const felles = [...del.felles.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m => xmlTekst(m[1]));
  return [...del.ark.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(([, rad]) => {
    const celler = {};
    for (const [, hode, inni = ''] of rad.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const kol = /\br="([A-Z]+)\d+"/.exec(hode)?.[1], v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inni)?.[1];
      const t = /\bt="s"/.test(hode) ? felles[Number(v)] : v === undefined ? xmlTekst(inni) : xmlTekst(v);
      if (kol && t) celler[kol] = t.trim();
    }
    return celler;
  });
}

const tett = s => String(s ?? '').replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
const erReg = s => /^[A-ZÆØÅ]{2}\d{4,5}$/.test(s);
const DRIVSTOFF = /diesel|ad[ -]?blue|bensin|gasoline|hvo/i, VEIAVGIFT = /^veiavgift\b/i;
const KOLONNER = { faktura: ['FAKTURANUMMER'], kort: ['KORTNUMMER'], tid: ['TRANSDATO'], vare: ['VARETEKST', 'BESKRIVELSE'], sted: ['STED'], liter: ['ANTALLLITER'], netto: ['NETTOLINJEBELØP'], brutto: ['LINJEBELØPINKMVA'], valuta: ['VALUTA'] };
// Arkivet har bilnummeret under overskriftene for saldo. Derfor letes det i flere kolonner.
const REGKOLONNER = ['BILREGNUMMER', 'BILKORTREGNR', 'KORTNAVN', 'INNGÅENDESALDO', 'SLUTTSALDO'];

function lesFyllinger(fil) {
  const [hode = {}, ...rader] = lesArk(fil), kol = navn => Object.keys(hode).find(k => navn.includes(tett(hode[k])));
  const k = Object.fromEntries(Object.entries(KOLONNER).map(([id, navn]) => [id, kol(navn)])), regKol = REGKOLONNER.map(n => kol([n])).filter(Boolean);
  if (['faktura', 'kort', 'tid', 'vare', 'netto', 'brutto', 'valuta'].some(id => !k[id])) throw feil('Kjenner ikke igjen filen som en kjøpsrapport for drivstoff.');
  const like = new Map(), fyllinger = [];
  let andre = 0;
  for (const r of rader) {
    if (!r[k.faktura]) continue;
    const tall = id => Number(r[k[id]] || 0), vare = r[k.vare] || '', netto = tall('netto'), brutto = tall('brutto'), liter = tall('liter');
    const minutt = Math.round(Number(r[k.tid]) * 1440), valuta = (r[k.valuta] || '').toUpperCase();
    const vei = VEIAVGIFT.test(vare);
    if (!vei && !DRIVSTOFF.test(vare)) { andre++; continue; }
    if (!(minutt > 36_526 * 1440 && minutt < 73_050 * 1440) || ![netto, brutto, liter].every(Number.isFinite) || !/^[A-Z]{3}$/.test(valuta)) throw feil('En av linjene i rapporten mangler dato, beløp eller valuta. Ingenting er lagt inn.');
    const kort = /^\d{8,24}$/.test(r[k.kort] || '') ? r[k.kort] : '';
    // Samme fylling kan stå i både rapporten og arkivet. To helt like linjer i samme fil er to fyllinger.
    const lik = [r[k.faktura], kort, minutt, liter.toFixed(2), netto.toFixed(2)].join('|'), nr = (like.get(lik) || 0) + 1;
    like.set(lik, nr);
    fyllinger.push({ type: vei ? 'vei' : 'drivstoff', nokkel: `${lik}|${nr}`, faktura: r[k.faktura].slice(0, 30), kort, reg: regKol.map(c => tett(r[c])).find(erReg) || '', dag: new Date(Date.UTC(1899, 11, 30) + minutt * 60_000).toISOString().slice(0, 10), vare: vare.slice(0, 100), sted: (r[k.sted] || '').slice(0, 100), liter, netto, brutto, valuta });
  }
  if (!fyllinger.length) throw feil('Fant ingen fyllinger i filen.');
  return { fyllinger, andre };
}

module.exports = { lesArk, lesFyllinger };
