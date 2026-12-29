'use strict';
// Henter bomstasjoner og takster fra Nasjonal vegdatabank (Statens vegvesen, åpne data, NLOD).
const BASE = 'https://nvdbapiles.atlas.vegvesen.no/vegobjekter/api/v4/vegobjekter/45?inkluder=egenskaper&antall=1000';
const KEEP = 24 * 60 * 60_000, RETRY = 60_000;

const price = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const text = v => String(v ?? '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

function parseTolls(objects) {
  const byName = new Map();
  for (const o of objects) {
    const e = Object.fromEntries((o.egenskaper || []).map(x => [x.navn, x.verdi]));
    const navn = text(e['Navn bomstasjon']), pris = price(e['Takst liten bil']), type = e.Bomstasjonstype;
    // Bompenger som betales på fergen, hører til fergeprisen.
    if (!navn || !pris || type === 'Ferjeinnkrevingspunkt') continue;
    const anlegg = text(e['Navn bompengeanlegg']), rush = price(e['Rushtidstakst liten bil']);
    const regel = e.Timesregel, id = e['Timesregel, passeringsgruppe'];
    const gruppe = regel === 'Ikke timesregel' ? null : id ? String(id) : regel && anlegg ? anlegg : null;
    const periode = del => e[`Rushtid ${del}, fra`] && e[`Rushtid ${del}, til`] ? `${e[`Rushtid ${del}, fra`]}–${e[`Rushtid ${del}, til`]}` : '';
    const toll = { id: o.id, navn, anlegg, pris, rush: rush > pris ? rush : null, rushtid: [periode('morgen'), periode('ettermiddag')].filter(Boolean).join(' og '),
      gruppe, enveis: /metrering/.test(e.Innkrevningsretning || ''), rabatt: type === 'AutoPASS bomstasjon', rushMangler: false, flerePriser: false };
    // Samme bom ligger ofte inne flere ganger. Er prisene ulike, brukes den høyeste, og det vises.
    const key = (navn + '|' + anlegg).toLowerCase(), old = byName.get(key);
    if (!old) { byName.set(key, toll); continue; }
    const best = toll.pris > old.pris ? toll : old;
    byName.set(key, { ...best, rush: Math.max(old.rush || 0, toll.rush || 0) || null, enveis: old.enveis && toll.enveis,
      flerePriser: old.flerePriser || old.pris !== toll.pris || old.rush !== toll.rush });
  }
  const list = [...byName.values()];
  const withRush = new Set(list.filter(t => t.rush && t.gruppe).map(t => t.gruppe));
  for (const t of list) t.rushMangler = !t.rush && withRush.has(t.gruppe);
  return list.sort((a, b) => a.navn.localeCompare(b.navn, 'nb'));
}

function createTolls({ fetchImpl = fetch, now = Date.now } = {}) {
  let saved = null, pending = null, failedAt = -Infinity;
  async function load() {
    const objects = [];
    let start = '';
    for (let page = 0; page < 10; page++) {
      const res = await fetchImpl(BASE + (start && '&start=' + encodeURIComponent(start)), {
        headers: { Accept: 'application/json', 'X-Client': 'portal' }, signal: AbortSignal.timeout(20_000), redirect: 'error' });
      if (!res.ok) throw new Error('Vegdatabanken svarte ' + res.status);
      const d = await res.json(), next = d.metadata?.neste?.start;
      if (!Array.isArray(d.objekter)) throw new Error('Uventet svar fra vegdatabanken');
      objects.push(...d.objekter);
      if (!d.objekter.length || !next || next === start) break;
      start = next;
    }
    const bommer = parseTolls(objects);
    if (!bommer.length) throw new Error('Vegdatabanken ga ingen bomstasjoner');
    return { hentet: now(), bommer };
  }
  // Listen hentes høyst én gang i døgnet. Svikter Vegvesenet, brukes den forrige.
  return async function tolls() {
    if (saved && now() - saved.hentet < KEEP) return saved;
    if (!pending && now() - failedAt >= RETRY) {
      pending = load().then(r => { saved = r; }, e => { failedAt = now(); console.error('Bompriser:', e.message); }).finally(() => { pending = null; });
    }
    await pending;
    return saved;
  };
}

module.exports = { createTolls, parseTolls };
