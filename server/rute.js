'use strict';
// Henter km, tid, bom og ferge fra API-et bak bompengekalkulator.no (developer.dib.no).
// Nøkkelen ligger bare på serveren.
const BASE = 'https://dibkunnskapapi.azure-api.net/vCustomer/api';
const FUEL = { bensin: 1, diesel: 2, el: 3 };
const LENGTH = { kort: '6.0', lang: '8.0' };
const KEEP = 60 * 60_000;

const fail = (status, message) => Object.assign(new Error(message), { status, visible: true });
const parseKm = s => { const n = parseFloat(String(s).replace(/[^\d,.]/g, '').replace(',', '.')); return n > 0 ? n : null; };
function parseMinutes(s) {
  const part = re => Number((String(s).match(re) || [])[1] || 0);
  return part(/(\d+)\s*d/i) * 1440 + part(/(\d+)\s*t/i) * 60 + part(/(\d+)\s*m/i) || null;
}

function createRoute({ key, fetchImpl = fetch, now = Date.now }) {
  const cache = new Map(); // samme oppslag i løpet av en time bruker ikke av kvoten

  async function api(path, body) {
    let res;
    try {
      res = await fetchImpl(BASE + path, {
        method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000), redirect: 'error',
        headers: { 'Ocp-Apim-Subscription-Key': key, ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body)
      });
    } catch { throw fail(502, 'Får ikke kontakt med bompengekalkulatoren. Prøv igjen, eller fyll inn selv.'); }
    if (res.status === 401) throw fail(502, 'Bompengekalkulatoren godtar ikke API-nøkkelen.');
    if (res.status === 403 || res.status === 429) throw fail(503, 'Kvoten hos bompengekalkulatoren er brukt opp for øyeblikket. Vent litt, eller fyll inn selv.');
    if (!res.ok) throw fail(502, 'Bompengekalkulatoren svarte med en feil. Prøv igjen, eller fyll inn selv.');
    try { return await res.json(); } catch { throw fail(502, 'Bompengekalkulatoren ga et svar som ikke kunne leses.'); }
  }
  async function place(name) {
    const found = await api(`/Address/GetGooglePlaces/${encodeURIComponent(name.replace(/[/\\?#%]/g, ' '))}/true`);
    const p = Array.isArray(found) ? found[0] : null;
    if (!p?.Latitude || !p?.Longitude) throw fail(404, `Fant ikke stedet «${name}».`);
    return { name: p.Name || name, point: { Latitude: String(p.Latitude), Longitude: String(p.Longitude) } };
  }
  function leg(routes) {
    const r = Array.isArray(routes) ? routes[0] : null; // første forslag er standardruten
    const km = parseKm(r?.DistanseNice), minutes = parseMinutes(r?.TidNice), cost = Number(r?.Rabattert ?? NaN);
    if (!km || !minutes || !(cost >= 0)) throw fail(502, 'Fant ingen rute mellom stedene.');
    return { km, minutes, cost, points: (r.AvgiftsPunkter || []).map(p => ({
      name: String(p.Navn || ''), price: (p.Avgifter || []).reduce((sum, a) => sum + (Number(a.PrisRabbattert) || 0), 0) })) };
  }

  return async function find(q) {
    const from = String(q.fra || '').trim(), to = String(q.til || '').trim(), back = q.retur === '1';
    if (from.length < 2 || to.length < 2 || from.length > 100 || to.length > 100) throw fail(400, 'Skriv inn både fra-sted og bestemmelsessted.');
    const time = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(q.avreise || '');
    if (!time || !Object.hasOwn(FUEL, q.drivstoff) || !Object.hasOwn(LENGTH, q.lengde)) throw fail(400, 'Velg avreise, drivstoff og lengde.');
    const id = JSON.stringify([from.toLowerCase(), to.toLowerCase(), back, q.avreise, q.drivstoff, q.lengde]);
    for (const [k, v] of cache) if (v.until <= now()) cache.delete(k);
    if (cache.has(id)) return cache.get(id).answer;

    const [a, b] = await Promise.all([place(from), place(to)]);
    const r = await api('/bomstasjoner/GetFeesByWaypoints', {
      Fra: a.point, Til: b.point, Vialiste: [], Dato_yyyymmdd: time[1] + time[2] + time[3], Tidspunkt_hhmm: time[4] + time[5],
      Bilsize: 1, Litenbiltype: FUEL[q.drivstoff], Storbiltype: 0, Billengdeunder: LENGTH[q.lengde], Retur: back ? '1' : '0', Tidsreferanser: '1'
    });
    const legs = [leg(r?.Tur), ...(back ? [leg(r?.Retur)] : [])];
    const sum = k => legs.reduce((n, l) => n + l[k], 0);
    const answer = { fra: a.name, til: b.name, retur: back, km: Math.round(sum('km')), minutter: sum('minutes'), bom: Math.round(sum('cost') * 100) / 100,
      punkter: legs.flatMap(l => l.points) };
    if (cache.size < 500) cache.set(id, { answer, until: now() + KEEP });
    return answer;
  };
}

module.exports = { createRoute, parseKm, parseMinutes };
