'use strict';
// Laster opp kjøpsrapporter for drivstoff fra nettleseren, enkeltvis eller en hel mappe. Andre filer i mappen hoppes over.
const status = document.getElementById('status'), knapper = [...document.querySelectorAll('button[data-velg]')];
for (const knapp of knapper) {
  const velg = document.getElementById(knapp.dataset.velg);
  knapp.disabled = false;
  knapp.addEventListener('click', () => velg.click());
  velg.addEventListener('change', async () => {
    const filer = [...velg.files].filter(f => /\.xlsx$/i.test(f.name) && !f.name.startsWith('~$')), feil = [];
    const valgt = velg.files.length;
    velg.value = '';
    if (!filer.length) { if (valgt) status.textContent = 'Fant ingen Excel-filer (.xlsx).'; return; }
    for (const k of knapper) k.disabled = true;
    for (const [i, fil] of filer.entries()) {
      status.textContent = `Leser ${i + 1} av ${filer.length} …`;
      try {
        const r = await fetch('/regnskap/drivstoff/fil', { method: 'POST', redirect: 'manual', body: fil, headers: { 'Content-Type': 'application/octet-stream' } });
        if (r.type === 'opaqueredirect') { location.href = '/logg-inn'; return; }
        if (!r.ok) feil.push(`${fil.name}: ${(await r.json().catch(() => ({}))).feil || 'Noe gikk galt.'}`);
      } catch { feil.push(`${fil.name}: Fikk ikke lest eller sendt filen.`); }
    }
    if (!feil.length) { location.href = '/regnskap/drivstoff?lest=' + filer.length; return; }
    for (const k of knapper) k.disabled = false;
    status.textContent = `${filer.length - feil.length} av ${filer.length} filer er lest. ${feil.join(' ')} Last siden på nytt for å se fyllingene.`;
  });
}
