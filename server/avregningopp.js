'use strict';
// Laster opp avregninger fra nettleseren, én fil om gangen.
const velg = document.getElementById('filer'), knapp = document.getElementById('lastopp'), status = document.getElementById('status');
knapp.disabled = false;
knapp.addEventListener('click', () => velg.click());
velg.addEventListener('change', async () => {
  const filer = [...velg.files], feil = [];
  velg.value = '';
  if (!filer.length) return;
  knapp.disabled = true;
  for (const [i, fil] of filer.entries()) {
    status.textContent = `Leser ${i + 1} av ${filer.length} …`;
    try {
      const r = await fetch('/regnskap/avregning/fil', { method: 'POST', redirect: 'manual', body: fil, headers: { 'Content-Type': 'application/octet-stream', 'X-Navn': encodeURIComponent(fil.name) } });
      if (r.type === 'opaqueredirect') { location.href = '/logg-inn'; return; }
      if (!r.ok) feil.push(`${fil.name}: ${(await r.json().catch(() => ({}))).feil || 'Noe gikk galt.'}`);
    } catch { feil.push(`${fil.name}: Fikk ikke lest eller sendt filen.`); }
  }
  if (!feil.length) { location.href = '/regnskap/avregning'; return; }
  knapp.disabled = false;
  status.textContent = `${filer.length - feil.length} av ${filer.length} filer er lest. ${feil.join(' ')} Last siden på nytt for å se listen.`;
});
