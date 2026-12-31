'use strict';
// Henter avregninger fra mappen «Avregning» i e-posten (Microsoft Graph). Tilgangen er bare lesing (Mail.Read),
// og eieren gir den selv hos Microsoft med en kode. Portalen ser aldri passordet.
const LOGIN = 'https://login.microsoftonline.com', GRAPH = 'https://graph.microsoft.com/v1.0', SCOPE = 'offline_access https://graph.microsoft.com/Mail.Read';
const MAPPE = 'Avregning', DAG = 86_400_000, GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const synlig = tekst => Object.assign(new Error(tekst), { visible: true });

// store: les(), skriv(felter), nyNokkel(ny, gammel), sett(id) og husk(id, feil). lagre(data, navn) legger inn én avregning.
function createMail({ store, lagre, maks, fetchImpl = fetch, now = Date.now }) {
  let kode = null, iGang = null;
  const kall = (url, o = {}) => fetchImpl(url, { ...o, signal: AbortSignal.timeout(20_000) }).catch(() => { throw synlig('Får ikke kontakt med Microsoft nå.'); });
  async function innlogging(tenant, del, felter) {
    const r = await kall(`${LOGIN}/${tenant}/oauth2/v2.0/${del}`, { method: 'POST', body: new URLSearchParams(felter) });
    return { ok: r.ok, status: r.status, d: await r.json().catch(() => ({})) };
  }

  async function koble(client, tenant) {
    if (!GUID.test(client) || !GUID.test(tenant)) throw synlig('Program-ID og katalog-ID skal være på formen 00000000-0000-0000-0000-000000000000.');
    const { ok, d } = await innlogging(tenant, 'devicecode', { client_id: client, scope: SCOPE });
    if (!ok || !/^https:\/\/([a-z.]+\.)?microsoft(online)?\.com\//.test(d.verification_uri || '')) throw synlig('Microsoft godtok ikke ID-ene. Kontroller dem og prøv igjen.');
    store.skriv({ client, tenant });
    kode = { client, tenant, hemmelig: d.device_code, tekst: d.user_code, url: d.verification_uri, til: now() + d.expires_in * 1000 };
  }

  async function godkjent() {
    if (!kode || kode.til < now()) { kode = null; throw synlig('Koden er utløpt. Hent en ny.'); }
    const { ok, d } = await innlogging(kode.tenant, 'token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: kode.client, device_code: kode.hemmelig });
    if (!ok || !d.refresh_token) {
      if (d.error === 'authorization_pending' || d.error === 'slow_down') throw synlig('Microsoft har ikke fått godkjenningen ennå. Fullfør den der, vent noen sekunder og prøv igjen.');
      kode = null;
      throw synlig(d.error === 'authorization_declined' ? 'Tilgangen ble avslått hos Microsoft.' : 'Microsoft ga ikke tilgang. Hent en ny kode og prøv igjen.');
    }
    kode = null;
    store.skriv({ refresh: d.refresh_token, since: store.les()?.since || now(), error: null });
  }

  async function hent() {
    const s = store.les();
    if (!s?.refresh) throw synlig('E-posten er ikke koblet til.');
    const { ok, d, status } = await innlogging(s.tenant, 'token', { grant_type: 'refresh_token', client_id: s.client, refresh_token: s.refresh, scope: SCOPE });
    if (!ok || !d.access_token) {
      if (status >= 500 || status === 429) throw synlig('Microsoft svarer ikke nå.');
      store.nyNokkel(null, s.refresh);
      throw synlig('Tilgangen til e-posten er utløpt eller trukket tilbake. Koble til på nytt.');
    }
    if (d.refresh_token) store.nyNokkel(d.refresh_token, s.refresh);
    const graf = async url => {
      const r = await kall(url, { headers: { Authorization: 'Bearer ' + d.access_token } });
      if (!r.ok) throw synlig(`Fikk ikke lest e-posten (feil ${r.status}).`);
      return r;
    };
    const start = now(), q = o => '?' + Object.entries(o).map(([k, v]) => `$${k}=${encodeURIComponent(v)}`).join('&');
    const mappe = (await (await graf(`${GRAPH}/me/mailFolders${q({ filter: `displayName eq '${MAPPE}'`, select: 'id' })}`)).json()).value[0];
    if (!mappe) throw synlig(`Fant ikke mappen «${MAPPE}» i e-posten.`);
    let nye = 0, url = `${GRAPH}/me/mailFolders/${encodeURIComponent(mappe.id)}/messages${q({ filter: `receivedDateTime ge ${new Date(s.since).toISOString()} and hasAttachments eq true`, orderby: 'receivedDateTime', select: 'id', top: 50 })}`;
    while (url) {
      const side = await (await graf(url)).json();
      for (const { id } of side.value) {
        if (store.sett(id)) continue;
        const base = `${GRAPH}/me/messages/${encodeURIComponent(id)}/attachments`, feil = [];
        for (const v of (await (await graf(base + q({ select: 'id,name,size' }))).json()).value) {
          const navn = String(v.name || '').replace(/[\x00-\x1f\\/]/g, '_').slice(-200);
          if (!/\.pdf$/i.test(navn)) continue;
          if (v.size > maks) { feil.push(`${navn}: Filen er for stor.`); continue; }
          const data = Buffer.from(await (await graf(`${base}/${encodeURIComponent(v.id)}/$value`)).arrayBuffer());
          try { await lagre(data, navn); nye++; } catch (e) {
            if (!e.fil) throw e;
            if (e.status !== 409) feil.push(`${navn}: ${e.message}`); // 409 er en avregning som alt ligger inne
          }
        }
        store.husk(id, feil.join(' '));
      }
      url = side['@odata.nextLink'];
      if (url && !url.startsWith(GRAPH + '/')) url = null;
    }
    // Ser 30 dager bakover neste gang, så e-post som flyttes inn i mappen senere, også blir med.
    store.skriv({ checked: start, error: null, since: Math.max(s.since, start - 30 * DAG) });
    return nye;
  }

  // Én henting om gangen. Feil vises på siden, og neste runde prøver igjen.
  function sjekk() {
    iGang ||= hent().then(nye => ({ nye }), e => {
      if (!e.visible) console.error('Feil i henting av e-post:', e.message);
      const error = e.visible ? e.message : 'Noe gikk galt i hentingen.';
      store.skriv({ error });
      return { error };
    }).finally(() => { iGang = null; });
    return iGang;
  }

  return { koble, godkjent, sjekk, avbryt: () => { kode = null; }, kode: () => (kode && kode.til > now() ? { tekst: kode.tekst, url: kode.url } : null) };
}

module.exports = { createMail };
