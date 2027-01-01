'use strict';
// Laster opp mapper med timelister fra nettleseren, én fil om gangen.
const FILTYPER = /\.(xlsx|xlsm|xls|ods|csv|pdf|docx)$/i;

// Deler valgte filer i dem som kan lastes opp, og navnene på dem som hoppes over.
function sorterFiler(filer, standard = 'Timelister') {
  const med = [], hoppet = [];
  for (const fil of filer) {
    const deler = (fil.webkitRelativePath || fil.name).split('/'), navn = deler.pop();
    if (/^(~\$|\.)/.test(navn) || !FILTYPER.test(navn)) hoppet.push(navn);
    else med.push({ fil, navn: navn.normalize('NFC'), mappe: (deler.join('/') || standard).normalize('NFC') });
  }
  return { med, hoppet };
}

if (typeof module !== 'undefined') module.exports = { sorterFiler, FILTYPER };
if (typeof document !== 'undefined') {
  const velg = document.getElementById('mappe'), knapp = document.getElementById('lastopp'), status = document.getElementById('status');
  const finnes = new Set([...document.querySelectorAll('[data-fil]')].map(e => e.dataset.fil));

  for (const skjema of document.querySelectorAll('form[data-sporsmal]')) {
    skjema.querySelector('button').disabled = false;
    skjema.addEventListener('submit', e => { if (!confirm(skjema.dataset.sporsmal)) e.preventDefault(); });
  }

  if (knapp) { // bare administrator laster opp
  knapp.disabled = false;
  knapp.addEventListener('click', () => velg.click());
  velg.addEventListener('change', async () => {
    const { med, hoppet } = sorterFiler(velg.files, velg.dataset.mappe);
    velg.value = '';
    if (!med.length) { status.textContent = velg.dataset.mappe ? 'Filtypen kan ikke brukes. Velg PDF, Word eller Excel.' : 'Fant ingen timelister i mappen.'; return; }
    const like = med.filter(m => finnes.has(m.mappe + '/' + m.navn)).length;
    if (like && !confirm(`${like} av filene ligger i portalen fra før og blir erstattet. Fortsette?`)) { status.textContent = 'Avbrutt. Ingenting er endret.'; return; }
    knapp.disabled = true;
    const feil = [];
    let ferdig = 0;
    for (const m of med) {
      status.textContent = `Laster opp ${ferdig + feil.length + 1} av ${med.length} …`;
      try {
        const r = await fetch(velg.dataset.til || '/timelister/fil', { method: 'POST', redirect: 'manual', body: m.fil,
          headers: { 'Content-Type': 'application/octet-stream', 'X-Mappe': encodeURIComponent(m.mappe), 'X-Navn': encodeURIComponent(m.navn) } });
        if (r.type === 'opaqueredirect') { location.href = '/logg-inn'; return; }
        if (r.ok) ferdig++; else feil.push(`${m.navn}: ${(await r.json().catch(() => ({}))).feil || 'Noe gikk galt.'}`);
      } catch { feil.push(`${m.navn}: Fikk ikke lest eller sendt filen.`); }
    }
    if (!feil.length && !hoppet.length) { location.reload(); return; }
    knapp.disabled = false;
    status.textContent = `${ferdig} av ${med.length} filer er lastet opp.`
      + (feil.length ? ` Feilet: ${feil.join(' ')}` : '') + (hoppet.length ? ` Hoppet over: ${hoppet.join(', ')}.` : '') + ' Last siden på nytt for å se listen.';
  });
  }
}
