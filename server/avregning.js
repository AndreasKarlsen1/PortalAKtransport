'use strict';
// Leser avregninger (PDF med tekst) fra oppdragsgiveren: hva hver bil har kjørt inn, kontrollert mot turene og totalen.
const zlib = require('node:zlib');
const { Worker, parentPort, workerData } = require('node:worker_threads');

const feil = tekst => Object.assign(new Error(tekst), { visible: true });
const BELOP = /^\d{1,3}(\.\d{3})*,\d\d-?$/;
// «19.000,00-» → -1900000. Regner i øre, så summene kan sammenlignes nøyaktig.
const ore = s => { const n = Number(s.replace(/\D/g, '')); return s.endsWith('-') ? -n : n; };

const tegn = s => s.replace(/\\([0-7]{1,3}|[\s\S])/g, (_, c) => /^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8) & 255) : ({ n: '\n', r: '\r', t: '\t' })[c] ?? c);

// Tekstbitene i den rekkefølgen de er tegnet. Tegn fra egne skrifter (<006E>) hoppes over.
function tekster(pdf) {
  const s = pdf.toString('latin1'), ut = [];
  for (const m of s.matchAll(/(?<!end)stream\r?\n/g)) {
    const fra = m.index + m[0].length, til = s.indexOf('endstream', fra), hode = s.slice(Math.max(s.lastIndexOf(' obj', m.index), 0), m.index);
    if (til < 0 || /\/(Length1|Image|Subtype)\b/.test(hode)) continue;
    let t = s.slice(fra, til);
    if (/\/FlateDecode/.test(hode)) {
      try { t = zlib.inflateSync(pdf.subarray(fra, til), { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: 20_000_000 }).toString('latin1'); } catch { continue; }
    }
    if (!/\bBT\b/.test(t)) continue;
    for (const [, liste, en] of t.matchAll(/\[((?:\((?:\\[\s\S]|[^\\()])*\)|<[0-9A-Fa-f\s]*>|[^\]()<>])*)\]\s*TJ|\(((?:\\[\s\S]|[^\\()])*)\)\s*Tj/g)) {
      const bit = en ?? [...liste.matchAll(/\(((?:\\[\s\S]|[^\\()])*)\)/g)].map(x => x[1]).join('');
      if (tegn(bit).trim()) ut.push(tegn(bit).trim());
    }
  }
  return ut;
}

function lesAvregning(pdf) {
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw feil('Filen er ikke en PDF.');
  const t = tekster(pdf), etter = navn => t[t.indexOf(navn) + 1];
  if (t.length < 10) throw feil('Filen er et skannet bilde uten tekst. Skriv beløpene inn i mappene til bilene for hånd.');
  const nr = t.includes('Avregningsnr') ? etter('Avregningsnr') : '', d = /^(\d\d)\.(\d\d)\.(20\d\d)$/.exec(t.includes('Avregningsdato') ? etter('Avregningsdato') : '');
  const slutt = t.indexOf('TOTALT DENNE AVREGNING');
  if (!/^\d{1,12}$/.test(nr) || !d || slutt < 0) throw feil('Kjenner ikke igjen filen som en avregning.');
  // Rekkefølgen i filen er fritt, mva, totalt og pliktig.
  const [fritt, mva, totalt, pliktig] = t.slice(slutt + 1, slutt + 20).filter(x => BELOP.test(x)).map(ore);
  const turer = new Map(), biler = new Map(), legg = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
  let bil = '';
  for (let i = 0; i < slutt; i++) {
    if (t[i] === 'Tr.middel') bil = /^[A-ZÆØÅ]{2} ?\d{4,5}$/.test(t[i + 1]) ? t[i + 1].replace(' ', '') : '';
    if (t[i] === 'Sum' && BELOP.test(t[i - 1])) legg(turer, bil, ore(t[i - 1]));
    if (t[i] === 'Sum Bil' && BELOP.test(t[i + 2])) legg(biler, t[i + 1].replace(' ', ''), ore(t[i + 2]));
  }
  const uten = turer.get('') || 0, sum = [...biler.values()].reduce((a, b) => a + b, uten), netto = fritt + pliktig;
  const like = [...turer].every(([k, v]) => !k || biler.get(k) === v) && [...biler.keys()].every(k => turer.has(k));
  if (!turer.size || !like || sum !== netto || netto + mva !== totalt) throw feil('Summene i avregningen stemmer ikke med totalen. Ingenting er lagt inn.');
  return { nr, dato: `${d[3]}-${d[2]}-${d[1]}`, maned: `${d[3]}-${d[2]}`, biler: [...biler].map(([reg, v]) => ({ reg, belop: v / 100 })), uten: uten / 100, total: netto / 100 };
}

// Deler et beløp likt på n biler. De siste ørene går til den siste.
function del(belop, n) {
  const o = Math.round(belop * 100), hver = Math.trunc(o / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? o - hver * (n - 1) : hver) / 100);
}

// Filene kan komme fra hvem som helst på e-post. De leses derfor i en egen tråd med tids- og minnegrense, så en ødelagt fil ikke stopper portalen.
function lesTrygt(pdf, grense = 10_000) {
  return new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { lesPdf: pdf }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const slutt = (f, x) => { clearTimeout(tid); f(x); w.terminate(); }, tid = setTimeout(() => slutt(reject, feil('Filen tok for lang tid å lese.')), grense);
    w.once('message', m => m.feil ? slutt(reject, feil(m.feil)) : slutt(resolve, m.svar));
    w.once('error', () => slutt(reject, feil('Filen kan ikke leses.')));
  });
}
if (workerData?.lesPdf) {
  try { parentPort.postMessage({ svar: lesAvregning(Buffer.from(workerData.lesPdf)) }); } catch (e) { parentPort.postMessage({ feil: e.visible ? e.message : 'Filen kan ikke leses.' }); }
}

module.exports = { lesAvregning, lesTrygt, tekster, del };
