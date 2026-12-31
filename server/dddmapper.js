'use strict';
// Laster opp DDD-filer fra nettleseren, én om gangen. Portalen leser filen og velger mappen selv.
const DDDTYPER = /\.(ddd|tgd|c1b|v1b|esm)$/i;
const antall = n => `${n} ${n === 1 ? 'fil' : 'filer'}`;

// svar: [{ navn, mappe, ny } eller { navn, feil }]. Gir linjene som vises etter opplasting.
function oppsummer(svar) {
  const telle = ny => { const m = new Map(); for (const s of svar) if (!s.feil && s.ny === ny) m.set(s.mappe, (m.get(s.mappe) || 0) + 1); return [...m]; };
  const nye = telle(true), gamle = telle(false);
  return [
    ...nye.map(([mappe, n]) => `${mappe}: ${antall(n)} lagt inn`),
    ...gamle.map(([mappe, n]) => `${mappe}: ${antall(n)} lå der fra før`),
    ...svar.filter(s => s.feil).map(s => `${s.navn}: ${s.feil}`)
  ];
}

if (typeof module !== 'undefined') module.exports = { oppsummer, DDDTYPER };
if (typeof document !== 'undefined') {
  const velg = document.getElementById('filer'), knapp = document.getElementById('lastopp'), status = document.getElementById('status'), felt = document.getElementById('felt');
  const liste = () => document.getElementById('liste');
  let opptatt = false;

  // Sletting er sperret til denne koden kjører, så spørsmålet alltid kommer først.
  const klar = () => { for (const b of document.querySelectorAll('form[data-sporsmal] button')) b.disabled = false; };
  document.addEventListener('submit', e => { const s = e.target.dataset.sporsmal; if (s && !confirm(s)) e.preventDefault(); });

  async function lastOpp(filer) {
    if (opptatt || !filer.length) return;
    opptatt = knapp.disabled = true;
    const svar = [];
    for (const fil of filer) {
      status.textContent = `Laster opp ${svar.length + 1} av ${filer.length} …`;
      try {
        if (!DDDTYPER.test(fil.name)) { svar.push({ navn: fil.name, feil: 'Dette er ikke en DDD-fil.' }); continue; }
        const r = await fetch('/ddd/fil', { method: 'POST', redirect: 'manual', body: fil,
          headers: { 'Content-Type': 'application/octet-stream', 'X-Navn': encodeURIComponent(fil.name) } });
        if (r.type === 'opaqueredirect') { location.href = '/logg-inn'; return; }
        const d = await r.json().catch(() => ({}));
        svar.push(r.ok ? { navn: fil.name, mappe: d.mappe, ny: d.ny } : { navn: fil.name, feil: d.feil || 'Noe gikk galt.' });
      } catch { svar.push({ navn: fil.name, feil: 'Fikk ikke lest eller sendt filen.' }); }
    }
    status.replaceChildren(...oppsummer(svar).map(t => { const p = document.createElement('p'); p.textContent = t; return p; }));
    try {
      const r = await fetch('/ddd/mapper');
      const ny = new DOMParser().parseFromString(await r.text(), 'text/html').getElementById('liste');
      if (ny) { liste().replaceWith(ny); klar(); }
    } catch { status.append('Last siden på nytt for å se mappene.'); }
    opptatt = knapp.disabled = false;
  }

  klar();
  knapp.disabled = false;
  knapp.addEventListener('click', () => velg.click());
  velg.addEventListener('change', () => { const f = [...velg.files]; velg.value = ''; lastOpp(f); });
  document.addEventListener('dragover', e => { e.preventDefault(); felt.classList.add('over'); });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) felt.classList.remove('over'); });
  document.addEventListener('drop', e => { e.preventDefault(); felt.classList.remove('over'); lastOpp([...e.dataTransfer.files]); });
}
