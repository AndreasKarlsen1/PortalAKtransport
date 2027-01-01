'use strict';
// Henter avregninger fra mappen «Avregning» i e-posten (Microsoft Graph), og sender prisforespørsler fra nettsiden
// til eieren. Tilgangen er å lese og sende (Mail.Read og Mail.Send), ikke å endre eller slette,
// og eieren gir den selv ved å logge inn hos Microsoft (PKCE, uten hemmelighet). Portalen ser aldri passordet.
const { randomBytes, createHash } = require('node:crypto');
const LOGIN = 'https://login.microsoftonline.com', GRAPH = 'https://graph.microsoft.com/v1.0', SCOPE = 'offline_access https://graph.microsoft.com/Mail.Read', SEND = 'https://graph.microsoft.com/Mail.Send';
const MAPPE = 'Avregning', DAG = 86_400_000, GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const synlig = tekst => Object.assign(new Error(tekst), { visible: true });

// store: les(), skriv(felter), nyNokkel(ny, gammel), sett(id) og husk(id, feil). lagre(data, navn) legger inn én avregning.
function createMail({ store, lagre, maks, fetchImpl = fetch, now = Date.now }) {
  let venter = null, iGang = null;
  const kall = (url, o = {}) => fetchImpl(url, { ...o, signal: AbortSignal.timeout(20_000) }).catch(() => { throw synlig('Får ikke kontakt med Microsoft nå.'); });
  async function innlogging(tenant, del, felter) {
    const r = await kall(`${LOGIN}/${tenant}/oauth2/v2.0/${del}`, { method: 'POST', body: new URLSearchParams(felter) });
    return { ok: r.ok, status: r.status, d: await r.json().catch(() => ({})) };
  }

  // retur er adressen Microsoft sender eieren tilbake til. Den må være registrert på programmet.
  function koble(client, tenant, retur) {
    if (!GUID.test(client) || !GUID.test(tenant)) throw synlig('Program-ID og katalog-ID skal være på formen 00000000-0000-0000-0000-000000000000.');
    store.skriv({ client, tenant });
    const bevis = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url');
    const q = new URLSearchParams({ client_id: client, response_type: 'code', response_mode: 'query', redirect_uri: retur, scope: `${SCOPE} ${SEND}`, state, code_challenge: createHash('sha256').update(bevis).digest('base64url'), code_challenge_method: 'S256' });
    venter = { client, tenant, retur, bevis, state, url: `${LOGIN}/${tenant}/oauth2/v2.0/authorize?${q}`, til: now() + 15 * 60_000 };
  }

  // Microsoft har sendt eieren tilbake. state viser at svaret hører til innloggingen som ble startet her, og gjelder én gang.
  async function godkjent(svar) {
    const v = venter;
    if (!v || v.til < now() || svar.get('state') !== v.state) throw synlig('Innloggingen er utløpt. Trykk «Koble til e-posten» og prøv igjen.');
    venter = null;
    if (!svar.get('code')) throw synlig(svar.get('error') === 'access_denied' ? 'Tilgangen ble avslått hos Microsoft.' : 'Microsoft ga ikke tilgang. Prøv igjen.');
    const { ok, d } = await innlogging(v.tenant, 'token', { grant_type: 'authorization_code', client_id: v.client, code: svar.get('code'), redirect_uri: v.retur, code_verifier: v.bevis, scope: `${SCOPE} ${SEND}` });
    if (!ok || !d.refresh_token) throw synlig(`Microsoft ga ikke tilgang${Number.isInteger(d.error_codes?.[0]) ? ` (feil ${d.error_codes[0]})` : ''}. Prøv igjen.`);
    store.skriv({ refresh: d.refresh_token, send: /Mail\.Send\b/.test(d.scope || '') ? 1 : 0, since: store.les()?.since || now(), error: null });
  }

  // Sender en vanlig tekstmelding fra innboksen som er koblet til. svarTil er valgfri.
  async function send({ til, emne, tekst, svarTil }) {
    const s = store.les();
    if (!s?.refresh || !s.send) throw synlig('Portalen har ikke tilgang til å sende e-post.');
    const { ok, d } = await innlogging(s.tenant, 'token', { grant_type: 'refresh_token', client_id: s.client, refresh_token: s.refresh, scope: `offline_access ${SEND}` });
    if (!ok || !d.access_token) throw synlig('Microsoft ga ikke tilgang til å sende.');
    if (d.refresh_token) store.nyNokkel(d.refresh_token, s.refresh);
    const adresse = address => [{ emailAddress: { address } }];
    const r = await kall(`${GRAPH}/me/sendMail`, { method: 'POST', headers: { Authorization: 'Bearer ' + d.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ saveToSentItems: false, message: { subject: emne, body: { contentType: 'Text', content: tekst }, toRecipients: adresse(til), ...(svarTil && { replyTo: adresse(svarTil) }) } }) });
    if (r.status !== 202) throw synlig(`Fikk ikke sendt e-posten (feil ${r.status}).`);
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

  return { koble, godkjent, sjekk, send, avbryt: () => { venter = null; }, venter: () => (venter && venter.til > now() ? venter.url : null) };
}

module.exports = { createMail };
