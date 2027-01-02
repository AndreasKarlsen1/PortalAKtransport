'use strict';
// Kjøres automatisk når Railway bygger. Feiler en test, blir ikke versjonen lagt ut.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { createApp } = require('./server.js');
const { regnPris, regnVarebil, regnBom, sokBom } = require('./pris.js');
const { sorterFiler } = require('./timelister.js');
const { oppsummer } = require('./dddmapper.js');
const { lesTall, lesReg, regnKalkyle, regnManed, fasteBelop, utgift, dieselI, fortjeneste } = require('./kostnad.js');
const { lesAvregning, lesTrygt, del } = require('./avregning.js');
const { lesFyllinger } = require('./drivstoff.js');
require('../kilde/js/demo.js');
const { Demo } = globalThis;

const ADMIN = 'sjef@eksempel.no', PW = 'bare-for-testing-1';
const programFile = [path.join(__dirname, 'program.html'), path.join(__dirname, '..', 'DDD-analyse.html')].find(fs.existsSync);
let dir, server, port, clock = Date.now(), ipNo = 0;
// Etterligner API-et slik det er beskrevet på developer.dib.no.
let apiKall = [], apiStatus = 200;
const bomobjekt = (id, navn, pris, x = {}) => ({ id, egenskaper: Object.entries({ Bomstasjonstype: 'AutoPASS bomstasjon', 'Navn bomstasjon': navn, 'Navn bompengeanlegg': 'Byen', 'Takst liten bil': pris, Innkrevningsretning: 'Begge retninger', ...x }).map(([n, verdi]) => ({ navn: n, verdi })) });
const TIME = { Timesregel: 'Første passering gjelder', 'Timesregel, passeringsgruppe': 7 };
const bomdata = [
  bomobjekt(1, 'E1_Nord', 40, { ...TIME, 'Rushtidstakst liten bil': 60, 'Rushtid morgen, fra': '06:30', 'Rushtid morgen, til': '08:59' }),
  bomobjekt(2, 'Sør', 20, { ...TIME, Innkrevningsretning: 'Med metrering' }),
  bomobjekt(3, 'E1 Nord', 30, TIME),
  bomobjekt(4, 'Fjellveien', 50, { Bomstasjonstype: 'Bomstasjon for lokal/privat veg', Timesregel: 'Ikke timesregel', 'Timesregel, passeringsgruppe': 7 }),
  bomobjekt(5, 'Kaien', 99, { Bomstasjonstype: 'Ferjeinnkrevingspunkt' }), bomobjekt(6, 'Uten pris'), bomobjekt(7, 'Null', 0), { id: 8 }
];
const rutesvar = (km, tid, pris, navn) => [{ Name: 'E39', DistanseNice: km, TidNice: tid, Kostnad: pris * 2, Rabattert: pris, AvgiftsPunkter: [{ Navn: navn, Avgifter: [{ Feetype: 'bompenger', Pris: pris * 2, PrisRabbattert: pris }] }] }];
let falskPost = null; // etterligner Microsoft i testen av e-posthenting
async function falskApi(url, o) {
  if (/^https:\/\/(login\.microsoftonline|graph\.microsoft)\.com\//.test(url)) return falskPost(url, o);
  apiKall.push({ url, ...o });
  const svar = data => new Response(JSON.stringify(data), { status: apiStatus });
  if (apiStatus !== 200) return svar({});
  if (url.includes('/vegobjekter/45')) return svar(url.includes('start=') ? { objekter: bomdata.slice(3), metadata: { neste: { start: 'side2' } } } : { objekter: bomdata.slice(0, 3), metadata: { neste: { start: 'side2' } } });
  if (url.includes('/GetGooglePlaces/')) return svar(url.includes('Ukjent') ? [] : [{ Name: decodeURIComponent(url.split('/').at(-2)) + ', Norge', Id: 'x', Latitude: '58.8', Longitude: '5.7' }]);
  return svar({ Tur: rutesvar('286 km', '5 timer 43 min', 451.6, 'Ferje <b>A</b>'), Retur: JSON.parse(o.body).Retur === '1' ? rutesvar('286 km', '5 timer 44 min', 451.6, 'Bom B') : [] });
}
const options = () => ({ dbFile: path.join(dir, 'test.db'), programFile, adminEmail: ADMIN, startRates: { dogn: '1000', km: '10', farlig: '100', vmin: '900', vtimer: '3', vtime: '200', vkm: '5' }, routeKey: 'test-nokkel', fetchImpl: falskApi, now: () => clock });
const start = async () => { server = await createApp(options()); await new Promise(r => server.listen(0, '127.0.0.1', r)); port = server.address().port; };
const stop = () => new Promise(r => { server.close(r); server.closeAllConnections(); });

before(async () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-')); await start(); });
after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });

function call(method, url, { cookie = '', form, data, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const body = data ?? (form ? new URLSearchParams(form).toString() : '');
    const h = { ...(cookie && { cookie }), ...(method === 'POST' && { 'sec-fetch-site': 'same-origin', 'content-length': Buffer.byteLength(body) }), 'x-real-ip': 'test-' + (++ipNo), ...headers };
    for (const k in h) if (h[k] === undefined) delete h[k];
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: h }, res => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, to: res.headers.location, headers: res.headers, raw: Buffer.concat(parts), text: Buffer.concat(parts).toString('utf8'), cookie: (res.headers['set-cookie'] || [''])[0].split(';')[0] }));
    });
    req.on('error', reject); req.end(body);
  });
}
const login = (epost, passord, extra) => call('POST', '/logg-inn', { form: { epost, passord }, ...extra });
const tempFrom = r => r.text.match(/<code>([^<]+)<\/code>/)[1];
const idOf = async (cookie, name) => (await call('GET', '/brukere', { cookie })).text.split('<tr>').find(x => x.includes(name)).match(/name="id" value="(\d+)"/)[1];
async function newUser(admin, navn, epost, rolle = 'user') {
  const r = await call('POST', '/brukere/ny', { cookie: admin, form: { navn, epost, rolle } });
  assert.equal(r.status, 200); return tempFrom(r);
}
async function activeUser(admin, navn, epost, passord, rolle) {
  const temp = await newUser(admin, navn, epost, rolle), a = await login(epost, temp);
  const r = await call('POST', '/konto', { cookie: a.cookie, form: { naa: temp, ny: passord, ny2: passord } });
  assert.equal(r.status, 200); return r.cookie;
}

test('første gang: bare den med koden kan lage administrator, og bare én gang', async () => {
  const kode = server.setupCode;
  assert.match(kode, /^[0-9a-f]{6}(-[0-9a-f]{6}){3}$/);
  assert.equal((await call('GET', '/')).to, '/oppstart');
  assert.equal((await call('GET', '/logg-inn')).to, '/oppstart');
  const side = await call('GET', '/oppstart');
  assert.equal(side.status, 200); assert.ok(!side.text.includes(kode));
  const prov = (x = {}, extra) => call('POST', '/oppstart', { form: { kode, navn: 'Sjef', epost: ADMIN, ny: PW, ny2: PW, ...x }, ...extra });
  assert.equal((await prov({ kode: 'feil' })).status, 401);
  assert.equal((await prov({ kode: '' })).status, 401);
  assert.equal((await prov({ epost: 'annen@eksempel.no' })).status, 401, 'bare eierens adresse godtas');
  assert.equal((await prov({ navn: ' ' })).status, 400);
  assert.equal((await prov({ ny2: 'noe-annet-12345' })).status, 400);
  assert.equal((await prov({ ny: 'kort', ny2: 'kort' })).status, 400);
  assert.equal((await prov({}, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  // To samtidige forsøk gir bare én konto.
  const r = await Promise.all([prov(), prov()]);
  const inne = r.filter(x => x.to === '/' && x.cookie);
  assert.equal(inne.length, 1);
  const brukere = (await call('GET', '/brukere', { cookie: inne[0].cookie })).text;
  assert.equal(brukere.split('<tr>').length - 2, 1); // overskriftsrad + én bruker
  assert.equal((await call('GET', '/oppstart')).to, '/logg-inn');
  assert.equal((await prov({ ny: 'et-helt-annet-1', ny2: 'et-helt-annet-1' })).to, '/logg-inn');
  assert.equal((await login(ADMIN, 'et-helt-annet-1')).status, 401);
});

test('starter ikke uten eierens e-postadresse', async () => {
  for (const adminEmail of [undefined, '', 'ikke-epost'])
    await assert.rejects(createApp({ ...options(), dbFile: ':memory:', adminEmail }), /ADMIN_EPOST/);
});

test('uten innlogging vises ikke programmet', async () => {
  for (const url of ['/', '/ddd', '/ddd/mapper', '/ddd/fil/1', '/ddd/sjekk/1', '/dddmapper.js', '/prising', '/prising/varebil', '/prising/bommer', '/pris.js', '/timelister', '/timelister.js', '/timelister/fil/1', '/hms', '/hms/fil/1', '/kostnader', '/kostnader/1', '/regnskap', '/regnskap/1', '/konto', '/brukere', '/index.html', '/program.html', '/server.js', '/brukere.db', '/../server.js']) {
    const r = await call('GET', url);
    assert.equal(r.status, 303, url); assert.equal(r.to, '/logg-inn'); assert.equal(r.text, '');
  }
  assert.equal((await call('GET', '/helse')).status, 200);
  assert.match((await call('GET', '/logg-inn')).text, /AK Transport/);
});

test('administrator kommer inn og ser programmet', async () => {
  const r = await login(' SJEF@eksempel.no ', PW);
  assert.equal(r.status, 303); assert.equal(r.to, '/');
  const c = r.headers['set-cookie'][0];
  for (const x of ['__Host-', 'HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(c.includes(x), x);
  const hjem = await call('GET', '/', { cookie: r.cookie });
  assert.equal(hjem.status, 200); assert.match(hjem.text, /href="\/ddd\/mapper"/); assert.match(hjem.text, /href="\/prising"/);
  const p = await call('GET', '/ddd', { cookie: r.cookie });
  assert.equal(p.status, 200); assert.match(p.text, /<h1>Kjøre- og hviletid<\/h1>/); assert.match(p.text, /href="\/brukere"/);
  assert.equal(p.headers['cache-control'], 'no-store');
  assert.ok(p.text.includes("connect-src 'none'"), 'programmets egen sperre er bevart');
});

test('samme feilmelding for ukjent bruker og feil passord', async () => {
  const a = await login(ADMIN, 'feil-passord-her'), b = await login('ukjent@eksempel.no', 'feil-passord-her');
  assert.equal(a.status, 401); assert.equal(b.status, 401);
  assert.equal(a.text.replace(ADMIN, ''), b.text.replace('ukjent@eksempel.no', ''));
});

test('kontoen låses etter fem feil og åpnes etter 15 minutter', async () => {
  const admin = (await login(ADMIN, PW)).cookie;
  await activeUser(admin, 'Lås', 'laas@eksempel.no', 'riktig-passord-1');
  const r = await Promise.all(Array.from({ length: 8 }, () => login('laas@eksempel.no', 'feil-passord-her')));
  assert.deepEqual(r.map(x => x.status).sort(), [401, 401, 401, 401, 401, 429, 429, 429]);
  assert.equal((await login('laas@eksempel.no', 'riktig-passord-1')).status, 429);
  clock += 16 * 60_000;
  assert.equal((await login('laas@eksempel.no', 'riktig-passord-1')).status, 303);
});

test('mange forsøk fra samme nettadresse stoppes', async () => {
  const headers = { 'x-real-ip': 'angriper' };
  const r = await Promise.all(Array.from({ length: 32 }, (_, i) => login(`x${i}@eksempel.no`, 'feil', { headers })));
  assert.equal(r.filter(x => x.status === 429).length, 2);
});

test('ny bruker må velge eget passord og får ikke styre brukere', async () => {
  const admin = (await login(ADMIN, PW)).cookie, temp = await newUser(admin, 'Kari', 'kari@eksempel.no');
  const a = await login('kari@eksempel.no', temp);
  assert.equal(a.to, '/konto');
  assert.equal((await call('GET', '/', { cookie: a.cookie })).to, '/konto');
  const bytt = (ny, ny2 = ny, naa = temp) => call('POST', '/konto', { cookie: a.cookie, form: { naa, ny, ny2 } });
  assert.equal((await bytt('kort')).status, 400);
  assert.equal((await bytt('nytt-passord-123', 'noe-annet-12345')).status, 400);
  assert.equal((await bytt(temp)).status, 400);
  assert.equal((await bytt('nytt-passord-123', undefined, 'feil')).status, 401);
  const ok = await bytt('nytt-passord-123');
  assert.equal(ok.status, 200);
  assert.equal((await call('GET', '/', { cookie: a.cookie })).to, '/logg-inn', 'gammel økt er avsluttet');
  const p = await call('GET', '/', { cookie: ok.cookie });
  assert.equal(p.status, 200); assert.doesNotMatch(p.text, /href="\/brukere"/);
  assert.equal((await call('GET', '/brukere', { cookie: ok.cookie })).status, 403);
  assert.equal((await call('POST', '/brukere/ny', { cookie: ok.cookie, form: { navn: 'x', epost: 'x@y.no' } })).status, 403);
  assert.equal((await login('kari@eksempel.no', temp)).status, 401);
});

test('sperring, nytt passord og rolle virker straks', async () => {
  const admin = (await login(ADMIN, PW)).cookie;
  const ola = await activeUser(admin, 'Ola', 'ola@eksempel.no', 'ola-sitt-passord'), id = await idOf(admin, 'Ola');
  const gjor = what => call('POST', '/brukere/' + what, { cookie: admin, form: { id } });
  await gjor('rolle'); assert.equal((await call('GET', '/brukere', { cookie: ola })).status, 200);
  await gjor('rolle'); assert.equal((await call('GET', '/brukere', { cookie: ola })).status, 403);
  await gjor('sperr');
  assert.equal((await call('GET', '/', { cookie: ola })).to, '/logg-inn');
  assert.equal((await login('ola@eksempel.no', 'ola-sitt-passord')).status, 401);
  await gjor('sperr');
  assert.equal((await login('ola@eksempel.no', 'ola-sitt-passord')).status, 303);
  const temp = tempFrom(await gjor('passord'));
  assert.equal((await login('ola@eksempel.no', 'ola-sitt-passord')).status, 401);
  assert.equal((await login('ola@eksempel.no', temp)).to, '/konto');
});

test('administrator kan ikke stenge seg selv ute, og e-post er unik', async () => {
  const admin = (await login(ADMIN, PW)).cookie;
  for (const what of ['sperr', 'rolle', 'passord']) assert.equal((await call('POST', '/brukere/' + what, { cookie: admin, form: { id: 1 } })).status, 400);
  assert.equal((await call('POST', '/brukere/ny', { cookie: admin, form: { navn: 'Kopi', epost: 'SJEF@eksempel.no' } })).status, 409);
  assert.equal((await call('POST', '/brukere/ny', { cookie: admin, form: { navn: 'Kopi', epost: 'ikke-epost' } })).status, 400);
});

test('prisen regnes riktig', () => {
  const satser = { dogn: 1000, km: 10, farlig: 100, fortjeneste: 0 };
  assert.deepEqual(regnPris({ dogn: 1.5, km: 200, bom: 300 }, satser),
    { sjafor: 1500, bil: 2000, bom: 300, farlig: 0, kostnad: 3800, fortjeneste: 0, pris: 3800, mva: 950, medMva: 4750 });
  const adr = regnPris({ dogn: 1, km: 0, bom: 0, avsendere: '3' }, satser);
  assert.equal(adr.farlig, 300); assert.equal(adr.pris, 1300);
  assert.equal(regnPris({ avsendere: 2.9 }, satser).farlig, 200, 'bare hele avsendere');
  const med = regnPris({ dogn: '1', km: '100', bom: '' }, { dogn: '1000', km: '10', fortjeneste: '20' });
  assert.equal(med.pris, 2500); assert.equal(med.fortjeneste, 500);
  assert.equal(regnPris({ dogn: -1, km: 'x', bom: undefined }, satser).medMva, 0);
  const skjev = regnPris({ dogn: 0.5, km: 33.3, bom: 12.5 }, { dogn: 999, km: 7.77, fortjeneste: 13 });
  assert.equal(skjev.sjafor + skjev.bil + skjev.bom + skjev.fortjeneste, skjev.pris);
});

test('varebilprisen regnes riktig', () => {
  const satser = { vmin: 900, vtimer: 3, vtime: 200, vkm: 5 };
  assert.deepEqual(regnVarebil({ timer: '5.5', km: '100', bom: '50.4', tillegg: '100' }, satser),
    { minste: 900, ekstra: 500, bil: 500, bom: 50, tillegg: 100, pris: 2050, mva: 513, medMva: 2563, perKm: 20.5 });
  assert.equal(regnVarebil({ timer: 3, venting: 1.5, km: 0 }, satser).ekstra, 300, 'venting teller som tid');
  const kort = regnVarebil({ timer: 1, km: 0 }, satser);
  assert.equal(kort.pris, 900, 'minsteprisen gjelder også korte turer'); assert.equal(kort.ekstra, 0); assert.equal(kort.perKm, null);
});

test('bompriser: rabatt, rushtid og timesregel', () => {
  const nord = { pris: 40, rush: 60, gruppe: '7', rabatt: true }, sor = { pris: 20, rush: null, gruppe: '7', rabatt: true }, fjell = { pris: 50, rush: null, gruppe: null, rabatt: false };
  const v = (bom, tur, retur = '') => ({ bom, tur, retur });
  assert.deepEqual(regnBom([v(nord, 'vanlig', 'rush')], true), { linjer: [{ tur: 32, retur: 48 }], sum: 80 });
  assert.equal(regnBom([v(nord, 'vanlig', 'rush')], false).sum, 100);
  assert.deepEqual(regnBom([v(nord, 'vanlig', 'vanlig'), v(sor, 'vanlig', 'vanlig')], true).linjer, [{ tur: 32, retur: 0 }, { tur: 0, retur: 16 }], 'første bom betales, og rekkefølgen snus på hjemveien');
  assert.equal(regnBom([v(fjell, 'vanlig', 'vanlig'), v(fjell, 'vanlig')], true).sum, 150, 'privat vei uten rabatt og timesregel');
  assert.equal(regnBom([v(sor, 'rush')], true).sum, 16, 'uten rushtidspris brukes vanlig pris');
  assert.deepEqual(regnBom([], true), { linjer: [], sum: 0 });
});

test('bomsøk tåler ulike skrivemåter av veinummer', () => {
  const b = (navn, anlegg = '') => ({ navn, anlegg }), alle = [b('E39 Avkjøring', 'Nordpakken'), b('E 39 Øst'), b('E39 Nord'), b('Fv. 330 Hove'), b('E390 Annen')];
  const navn = q => sokBom(alle, q).map(x => x.navn);
  assert.deepEqual(navn('e39 øst'), ['E 39 Øst']); assert.deepEqual(navn('E 39 nord'), ['E39 Nord', 'E39 Avkjøring'], 'treff i navnet først');
  assert.deepEqual(navn('fv330'), ['Fv. 330 Hove']); assert.deepEqual(navn('Fv 330 hove'), ['Fv. 330 Hove']);
  assert.deepEqual(navn('  '), []); assert.deepEqual(navn('finnes ikke'), []);
});

test('bomlisten hentes fra vegdatabanken én gang i døgnet', async () => {
  const cookie = async () => (await login(ADMIN, PW)).cookie, hent = async () => call('GET', '/prising/bommer', { cookie: await cookie() });
  apiKall = []; apiStatus = 500;
  let r = await hent();
  assert.equal(r.status, 503); assert.match(JSON.parse(r.text).feil, /Fyll inn bom selv/);
  apiStatus = 200; assert.equal((await hent()).status, 503, 'venter litt før nytt forsøk'); assert.equal(apiKall.length, 1);
  clock += 61_000; apiKall = [];
  const svar = await Promise.all([hent(), hent()]);
  assert.equal(apiKall.length, 2, 'to sider, hentet én gang selv om to spør samtidig');
  assert.ok(apiKall.every(k => !k.headers['Ocp-Apim-Subscription-Key']));
  const { bommer } = JSON.parse(svar[0].text), nord = bommer.find(b => b.navn === 'E1 Nord'), sor = bommer.find(b => b.navn === 'Sør');
  assert.deepEqual(bommer.map(b => b.navn), ['E1 Nord', 'Fjellveien', 'Sør']);
  assert.equal(nord.pris, 40); assert.equal(nord.rush, 60); assert.equal(nord.rushtid, '06:30–08:59'); assert.equal(nord.gruppe, '7'); assert.ok(nord.flerePriser); assert.ok(!nord.enveis);
  assert.ok(sor.enveis); assert.ok(sor.rushMangler);
  assert.equal(bommer[1].gruppe, null); assert.equal(bommer[1].rabatt, false);
  clock += 25 * 3600_000; apiStatus = 500; const feil = await hent(); apiStatus = 200;
  assert.equal(feil.status, 200, 'forrige liste brukes når Vegvesenet svikter'); assert.equal(JSON.parse(feil.text).bommer.length, 3);
  const vare = (await call('GET', '/prising/varebil', { cookie: await cookie() })).text;
  assert.match(vare, /id="bomsok"/); assert.match(vare, />Bom og ferge, kr<\/label><input id="bom"/); assert.match(vare, /<dt>Bom og ferge<\/dt><dd data-ut="bom">/); assert.doesNotMatch(vare, /data-ut="ferge"/);
  assert.doesNotMatch((await call('GET', '/prising', { cookie: await cookie() })).text, /id="bomsok"/);
});

test('begge prissidene har lenke til bommer, ferger og kjøretid', async () => {
  const cookie = (await login(ADMIN, PW)).cookie;
  for (const url of ['/prising', '/prising/varebil']) {
    const lenker = (await call('GET', url, { cookie })).text.match(/<a class="go"[^>]*>[^<]*/g);
    assert.equal(lenker.length, 1, url); assert.match(lenker[0], /href="https:\/\/bompengekalkulator\.no\/" target="_blank" rel="noopener noreferrer">Se bommer, ferger og kjøretid/);
  }
});

test('bestemmelsessted gir km, tid, bom og ferge', async () => {
  const { parseKm, parseMinutes } = require('./rute.js');
  assert.deepEqual(['83 km', '1 083 km', '83,4 km', '', undefined].map(parseKm), [83, 1083, 83.4, null, null]);
  assert.deepEqual(['1 time 58 min', '5 timer 43 min', '45 min', '2 timer', '1 dag 2 timer', ''].map(parseMinutes), [118, 343, 45, 120, 1560, null]);
  const cookie = (await login(ADMIN, PW)).cookie;
  const form = { fra: 'Sandnes', til: 'Mongstad', retur: '1', avreise: '2027-01-15T07:45', drivstoff: 'diesel', lengde: 'kort' };
  const spor = (x = {}, extra) => call('POST', '/prising/rute', { cookie, form: { ...form, ...x }, ...extra });
  apiKall = [];
  const r = await spor(), svar = JSON.parse(r.text);
  assert.equal(r.status, 200);
  assert.deepEqual(svar, { fra: 'Sandnes, Norge', til: 'Mongstad, Norge', retur: true, km: 572, minutter: 687, bom: 903.2, punkter: [{ name: 'Ferje <b>A</b>', price: 451.6 }, { name: 'Bom B', price: 451.6 }] });
  const sendt = JSON.parse(apiKall.at(-1).body);
  assert.equal(sendt.Dato_yyyymmdd, '20270115'); assert.equal(sendt.Tidspunkt_hhmm, '0745'); assert.equal(sendt.Litenbiltype, 2); assert.equal(sendt.Bilsize, 1);
  assert.ok(apiKall.every(k => k.headers['Ocp-Apim-Subscription-Key'] === 'test-nokkel')); assert.ok(!r.text.includes('test-nokkel'));
  await spor(); assert.equal(apiKall.length, 3, 'samme oppslag hentes ikke på nytt');
  assert.equal(JSON.parse((await spor({ retur: '0' })).text).km, 286);
  assert.equal((await spor({ til: '' })).status, 400); assert.equal((await spor({ avreise: 'x' })).status, 400); assert.equal((await spor({ drivstoff: 'constructor' })).status, 400);
  assert.match((await spor({ til: 'Ukjent' })).text, /Fant ikke stedet/);
  assert.equal((await call('POST', '/prising/rute', { form })).to, '/logg-inn');
  assert.equal((await spor({}, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  apiStatus = 429; assert.match((await spor({ til: 'Bergen' })).text, /Kvoten/);
  apiStatus = 401; assert.match((await spor({ til: 'Bergen' })).text, /API-nøkkelen/);
  apiStatus = 200; assert.equal((await spor({ til: 'Bergen' })).status, 200, 'feil huskes ikke');
  const side = (await call('GET', '/prising/varebil', { cookie })).text;
  assert.match(side, /id="til"/); assert.ok(!side.includes('test-nokkel'));
});

test('varebil har egne satser som ikke påvirker lastebil', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Vare', 'vare@eksempel.no', 'vare-sitt-passord');
  const side = (c, url = '/prising/varebil') => call('GET', url, { cookie: c }), lagre = (c, form) => call('POST', '/prising/varebil', { cookie: c, form });
  const lastebil = (await side(admin, '/prising')).text.match(/<form class="card" id="tur"[^>]*>/)[0];
  assert.match((await side(admin)).text, /data-type="varebil" data-vmin="900" data-vtimer="3" data-vtime="200" data-vkm="5"/);
  assert.equal((await lagre(admin, { vmin: 1, vtimer: 25, vtime: 1, vkm: 1 })).status, 400);
  assert.equal((await lagre(bruker, { vmin: 1, vtimer: 1, vtime: 1, vkm: 1 })).status, 403);
  assert.equal((await lagre(admin, { vmin: 1000, vtimer: 4, vtime: 250, vkm: '6,5', dogn: 1 })).status, 200);
  const s = await side(bruker);
  assert.match(s.text, /data-vmin="1000" data-vtimer="4" data-vtime="250" data-vkm="6.5"/); assert.doesNotMatch(s.text, /Lagre satser/);
  assert.equal((await side(admin, '/prising')).text.match(/<form class="card" id="tur"[^>]*>/)[0], lastebil);
});

test('administrator endrer satser, vanlig bruker kan bare bruke dem', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Pris', 'pris@eksempel.no', 'pris-sitt-passord');
  const side = c => call('GET', '/prising', { cookie: c }), lagre = (c, form) => call('POST', '/prising', { cookie: c, form });
  let s = await side(admin);
  assert.match(s.text, /data-dogn="1000" data-km="10" data-farlig="100" data-fortjeneste="0"/); assert.match(s.text, /Lagre satser/);
  assert.match(s.headers['content-security-policy'], /script-src 'self'/);
  assert.equal((await call('GET', '/pris.js', { cookie: admin })).status, 200);
  for (const form of [{ dogn: 'x', km: 1, farlig: 1, fortjeneste: 1 }, { dogn: 1, km: -1, farlig: 1, fortjeneste: 1 }, { dogn: 1, km: 1, farlig: 1, fortjeneste: 91 }, { dogn: 1, km: 1, farlig: -1, fortjeneste: 1 }, { dogn: 1, km: 1, farlig: 1 }])
    assert.equal((await lagre(admin, form)).status, 400);
  assert.equal((await lagre(bruker, { dogn: 1, km: 1, farlig: 1, fortjeneste: 1 })).status, 403);
  assert.match((await side(bruker)).text, /data-dogn="1000" data-km="10"/, 'ingen av de avviste ble lagret');
  assert.equal((await lagre(admin, { dogn: '2000', km: '12,5', farlig: '200', fortjeneste: '0' })).status, 200);
  await stop(); await start();
  s = await side(bruker);
  assert.match(s.text, /data-dogn="2000" data-km="12.5" data-farlig="200" data-fortjeneste="0"/); assert.doesNotMatch(s.text, /Lagre satser/);
});

test('HMS: alle innloggede leser, bare administrator endrer', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Hms', 'hms@eksempel.no', 'hms-sitt-passord'), enc = encodeURIComponent;
  const last = (navn, data, cookie = admin, til = '/hms/fil') => call('POST', til, { cookie, data: Buffer.from(data), headers: { 'x-mappe': enc('HMS'), 'x-navn': enc(navn) } });
  const side = async cookie => (await call('GET', '/hms', { cookie })).text;
  assert.match(await side(admin), /Ingen dokumenter/); assert.match((await call('GET', '/', { cookie: bruker })).text, /href="\/hms"/);
  assert.equal((await last('Plan.pdf', 'en')).status, 200); assert.equal((await last('Plan.pdf', 'to')).status, 200);
  assert.equal((await last('a.exe', 'x')).status, 400); assert.equal((await last('Ny.pdf', 'x', bruker)).status, 403);
  assert.equal((await last('Ny.pdf', 'x', admin, '/timelister/fil')).status, 400, 'ikke via timelister');
  const s = await side(bruker), lenke = s.match(/href="(\/hms\/fil\/\d+)">Plan\.pdf/)[1], id = lenke.split('/').at(-1);
  assert.doesNotMatch(s, /Slett|Velg filer|<script/); assert.equal((await call('GET', lenke, { cookie: bruker })).text, 'to');
  assert.match(await side(admin), /Velg filer/);
  // HMS og timelister åpner aldri hverandres filer.
  assert.equal((await call('POST', '/timelister/fil', { cookie: admin, data: Buffer.from('hemmelig'), headers: { 'x-mappe': 'Lonn', 'x-navn': 'b.pdf' } })).status, 200);
  const t = (await call('GET', '/timelister', { cookie: admin })).text, annen = t.match(/fil\/(\d+)">b\.pdf/)[1];
  assert.doesNotMatch(t, /Plan\.pdf/); assert.doesNotMatch(await side(bruker), /b\.pdf/);
  assert.equal((await call('GET', '/hms/fil/' + annen, { cookie: bruker })).status, 404); assert.equal((await call('GET', '/timelister/fil/' + id, { cookie: admin })).status, 404);
  const slett = (url, form, cookie = admin) => call('POST', url, { cookie, form });
  assert.equal((await slett('/hms/slett', { id }, bruker)).status, 403); assert.equal((await slett('/hms/slett', { id: annen })).status, 404);
  assert.equal((await slett('/timelister/slett', { mappe: 'HMS' })).status, 404); assert.equal((await slett('/timelister/slett', { id })).status, 404);
  assert.equal((await slett('/hms/slett', { id })).status, 200); assert.match(await side(admin), /Ingen dokumenter/);
  assert.equal((await slett('/timelister/slett', { mappe: 'Lonn' })).status, 200);
});

test('timelister: bare administrator laster opp, henter og sletter', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Time', 'time@eksempel.no', 'time-sitt-passord');
  const innhold = Buffer.from([0x50, 0x4b, 3, 4, 0, 255, 254, 10, 13]), enc = encodeURIComponent;
  const last = (mappe, navn, data = innhold, cookie = admin, headers = {}) => call('POST', '/timelister/fil', { cookie, data, headers: { 'x-mappe': enc(mappe), 'x-navn': enc(navn), ...headers } });
  const side = async () => (await call('GET', '/timelister', { cookie: admin })).text;
  assert.match(await side(), /Ingen timelister/);
  assert.equal((await last('Prøve 2027', "01 Måned (A) 'x' – kopi.xlsx")).status, 200);
  assert.equal((await last('Prøve 2027', '<b>02.xlsx')).status, 200); assert.equal((await last('Annen', 'a.pdf')).status, 200);
  let s = await side();
  assert.match(s, /Prøve 2027 \(2 filer\)/); assert.match(s, /Annen \(1 fil\)/); assert.ok(!s.includes('<b>')); assert.ok(s.includes('&lt;b&gt;02.xlsx'));
  const lenke = s.match(/href="(\/timelister\/fil\/\d+)">01 M/)[1], fil = await call('GET', lenke, { cookie: admin });
  assert.deepEqual(fil.raw, innhold, 'filen er uendret');
  assert.equal(fil.headers['content-disposition'], "attachment; filename*=UTF-8''01%20M%C3%A5ned%20%28A%29%20%27x%27%20%E2%80%93%20kopi.xlsx");
  assert.equal(fil.headers['content-type'], 'application/octet-stream'); assert.equal(fil.headers['x-content-type-options'], 'nosniff');
  // Samme navn erstatter, og gir ikke en ekstra fil.
  await last('Annen', 'a.pdf', Buffer.from('ny')); s = await side();
  assert.match(s, /Annen \(1 fil\)/); assert.equal((await call('GET', s.match(/href="(\/timelister\/fil\/\d+)">a\.pdf/)[1], { cookie: admin })).text, 'ny');
  for (const [m, n, d] of [['M', 'a.html'], ['M', 'a.exe'], ['M', '../a.xlsx'], ['M', 'a\\b.xlsx'], ['M', 'a\nb.xlsx'], ['', 'a.xlsx'], ['M', ''], ['M', 'a.xlsx', Buffer.alloc(0)], ['M', 'x'.repeat(200) + '.xlsx']])
    assert.equal((await last(m, n, d)).status, 400, n);
  assert.equal((await last('M', 'a.xlsx', innhold, admin, { 'x-navn': '%E0%A4%A' })).status, 400);
  assert.equal((await last('M', 'a.xlsx', Buffer.alloc(5_000_001))).status, 413);
  assert.equal((await last('M', 'a.xlsx', innhold, admin, { 'sec-fetch-site': 'cross-site' })).status, 403);
  // Vanlige brukere ser, henter, laster opp og sletter ingenting.
  assert.doesNotMatch((await call('GET', '/', { cookie: bruker })).text, /timelister/); assert.match((await call('GET', '/', { cookie: admin })).text, /href="\/timelister"/);
  for (const url of ['/timelister', lenke]) { const r = await call('GET', url, { cookie: bruker }); assert.equal(r.status, 403); assert.ok(!r.text.includes('Prøve')); }
  assert.equal((await last('M', 'a.xlsx', innhold, bruker)).status, 403);
  const slett = (form, cookie = admin) => call('POST', '/timelister/slett', { cookie, form });
  assert.equal((await slett({ mappe: 'Annen' }, bruker)).status, 403); assert.equal((await call('POST', '/timelister/fil', { data: innhold })).to, '/logg-inn');
  await stop(); await start();
  s = await side(); assert.match(s, /Prøve 2027 \(2 filer\)/, 'ligger der etter omstart'); assert.match(s, /Annen \(1 fil\)/);
  assert.equal((await slett({ id: lenke.split('/').at(-1) })).status, 200); assert.equal((await call('GET', lenke, { cookie: admin })).status, 404);
  assert.match(await side(), /Prøve 2027 \(1 fil\)/);
  assert.equal((await slett({ mappe: 'Annen' })).status, 200); assert.equal((await slett({ mappe: 'Annen' })).status, 404); assert.equal((await slett({})).status, 404);
  assert.match(await side(), /Prøve 2027 \(1 fil\)/);
});

test('mappevalget hopper over låsefiler og andre filtyper', () => {
  const f = p => ({ name: p.split('/').at(-1), webkitRelativePath: p }), { med, hoppet } = sorterFiler([f('A/1.xlsx'), f('A/B/2.XLSX'), f('A/~$1.xlsx'), f('A/desktop.ini'), { name: 'løs.pdf' }]);
  assert.deepEqual(med.map(m => [m.mappe, m.navn]), [['A', '1.xlsx'], ['A/B', '2.XLSX'], ['Timelister', 'løs.pdf']]);
  assert.deepEqual(hoppet, ['~$1.xlsx', 'desktop.ini']);
});

test('DDD-mapper: filen legges i riktig mappe, og bare administrator ser den', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Ddd', 'ddd@eksempel.no', 'ddd-sitt-passord');
  const kort = (first, surname, start = 29_000_160) => Buffer.from(Demo.cardFile(Demo.shifts([{ start, plan: [['W', 30], ['D', 120], ['W', 30]] }]), { first, surname }));
  // Bilfil med bare oversikt: sertifikater, VIN, nummer, tid og tomme lister.
  const w = new Demo.Writer().u8(0x76).u8(1).fill(388).ascii('DEMO0000000000001', 17).u8(0x25).text('AB12345', 14).time(29_000_160).fill(67).u8(0).u8(0).fill(128), bil = Buffer.from(w.bytes());
  const last = (navn, data, cookie = admin, headers = {}) => call('POST', '/ddd/fil', { cookie, data, headers: { 'x-navn': encodeURIComponent(navn), ...headers } });
  const side = async () => (await call('GET', '/ddd/mapper', { cookie: admin })).text;
  assert.match(await side(), /Ingen DDD-filer/);
  const a = kort('OLA', 'NORDMANN'), svar = async (...x) => { const r = await last(...x); assert.equal(r.status, 200, r.text); return JSON.parse(r.text); };
  assert.deepEqual(await svar('a.DDD', a), { mappe: 'Ola Nordmann', ny: true });
  assert.deepEqual(await svar('annet navn.ddd', a), { mappe: 'Ola Nordmann', ny: false }, 'samme innhold lagres ikke to ganger');
  assert.deepEqual(await svar('<script><b>.DDD', kort('OLA', 'NORDMANN', 29_010_240)), { mappe: 'Ola Nordmann', ny: true });
  assert.deepEqual(await svar('k.DDD', kort('KARI', 'NORDMANN')), { mappe: 'Kari Nordmann', ny: true });
  assert.deepEqual(await svar('bil.DDD', bil), { mappe: 'AB 12345', ny: true });
  const s = await side();
  assert.match(s, /Ola Nordmann \(2 filer\)/); assert.match(s, /Kari Nordmann \(1 fil\)/); assert.match(s, /AB 12345 \(1 fil\)/); assert.ok(!s.includes('<b>'));
  assert.ok(s.indexOf('Førere') < s.indexOf('Ola Nordmann') && s.indexOf('Ola Nordmann') < s.indexOf('>Biler<') && s.indexOf('>Biler<') < s.indexOf('AB 12345'));
  // Sjekk åpner programmet med alle filene i mappen, og ingen andre.
  const mappe = s.split('<details').find(x => x.includes('Ola Nordmann (')), sjekk = mappe.match(/\/ddd\/sjekk\/\d+/)[0], fil = mappe.match(/href="(\/ddd\/fil\/\d+)">a\.DDD/)[1];
  const p = await call('GET', sjekk, { cookie: admin }), lagret = JSON.parse(p.text.match(/id="lagret">([^<]*)<\/script>/)[1]);
  assert.equal(p.status, 200); assert.ok(p.text.includes("connect-src 'none'"));
  assert.deepEqual(lagret.map(x => x.navn).sort(), ['<script><b>.DDD', 'a.DDD']);
  assert.deepEqual(Buffer.from(lagret.find(x => x.navn === 'a.DDD').data, 'base64'), a);
  assert.deepEqual((await call('GET', fil, { cookie: admin })).raw, a, 'filen er uendret');
  assert.doesNotMatch((await call('GET', '/ddd', { cookie: admin })).text, /id="lagret">/);
  for (const [n, d] of [['a.exe', a], ['', a], ['../a.DDD', a], ['a\nb.DDD', a], ['x.DDD', Buffer.from('dette er ikke en DDD-fil')], ['tom.DDD', Buffer.alloc(0)], ['uten navn.DDD', kort(' ', ' ')]]) assert.equal((await last(n, d)).status, 400, n);
  assert.equal((await last('a.DDD', Buffer.alloc(5_000_001))).status, 413);
  assert.equal((await last('b.DDD', a, admin, { 'sec-fetch-site': 'cross-site' })).status, 403);
  // Vanlige brukere kan bare sjekke egne filer uten lagring.
  assert.equal((await last('b.DDD', a, bruker)).status, 403);
  for (const url of ['/ddd/mapper', sjekk, fil]) { const r = await call('GET', url, { cookie: bruker }); assert.equal(r.status, 403, url); assert.ok(!r.text.includes('Nordmann')); }
  assert.doesNotMatch((await call('GET', '/', { cookie: bruker })).text, /ddd\/mapper/); assert.equal((await call('GET', '/ddd', { cookie: bruker })).status, 200);
  const slett = (form, cookie = admin) => call('POST', '/ddd/slett', { cookie, form });
  assert.equal((await slett({ mappe: 'Ola Nordmann' }, bruker)).status, 403);
  await stop(); await start();
  assert.match(await side(), /Ola Nordmann \(2 filer\)/, 'ligger der etter omstart');
  assert.equal((await slett({ id: fil.split('/').at(-1) })).status, 200); assert.equal((await call('GET', fil, { cookie: admin })).status, 404); assert.equal((await slett({})).status, 404);
  assert.equal((await slett({ mappe: 'Ola Nordmann' })).status, 200);
  const etter = await side(); assert.ok(!etter.includes('Ola Nordmann')); assert.match(etter, /Kari Nordmann \(1 fil\)/); assert.match(etter, /AB 12345/);
});

test('en godkjent PC kan bare legge inn DDD-filer', async () => {
  const crypto = require('node:crypto'), nokkel = crypto.randomBytes(32).toString('base64url'), hash = crypto.createHash('sha256').update(nokkel).digest('hex'), url = '/ddd/koble/' + hash;
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Pc', 'pc@eksempel.no', 'pc-sitt-passord-1');
  const data = Buffer.from(Demo.cardFile(Demo.shifts([{ start: 29_000_160, plan: [['W', 30], ['D', 60], ['W', 30]] }]), { first: 'PER', surname: 'PCSEN' }));
  const auth = { authorization: 'Bearer ' + nokkel }, pc = (method, u, extra = {}) => call(method, u, { ...extra, headers: { ...auth, 'sec-fetch-site': undefined, 'x-navn': 'per.DDD' } });
  assert.equal((await pc('POST', '/ddd/fil', { data })).status, 401, 'ikke godkjent ennå'); assert.equal((await pc('GET', '/ddd/enhet')).status, 401);
  // Uten innlogging: logg inn, og kom tilbake til godkjenningen.
  const ut = await call('GET', url); assert.equal(ut.to, '/logg-inn'); assert.equal(ut.cookie, '__Host-koble=' + hash);
  const inn = await login(ADMIN, PW, { cookie: ut.cookie }); assert.equal(inn.to, url); assert.match(inn.headers['set-cookie'][1], /^__Host-koble=;.*Max-Age=0/);
  assert.equal((await login(ADMIN, PW, { cookie: '__Host-koble=//ond.no' })).to, '/');
  const side = await call('GET', url, { cookie: inn.cookie }); assert.equal(side.status, 200); assert.ok(side.text.includes(`<code>${hash.slice(0, 3)} ${hash.slice(3, 6)}</code>`));
  assert.equal((await pc('GET', '/ddd/enhet')).status, 401, 'siden alene godkjenner ikke');
  assert.equal((await call('POST', url, { cookie: bruker })).status, 403);
  assert.equal((await call('POST', url, { cookie: admin, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403); assert.equal((await pc('GET', '/ddd/enhet')).status, 401);
  assert.match((await call('POST', url, { cookie: admin })).text, /PC-en er koblet til/); assert.equal((await call('POST', url, { cookie: admin })).status, 200);
  assert.equal((await pc('GET', '/ddd/enhet')).status, 200);
  assert.deepEqual(JSON.parse((await pc('POST', '/ddd/fil', { data })).text), { mappe: 'Per Pcsen', ny: true }); assert.equal(JSON.parse((await pc('POST', '/ddd/fil', { data })).text).ny, false);
  // Nøkkelen åpner ingenting annet.
  for (const u of ['/', '/ddd/mapper', '/ddd/fil/1', '/ddd/sjekk/1', '/timelister', '/brukere', '/konto']) assert.equal((await pc('GET', u)).to, '/logg-inn', u);
  for (const u of ['/ddd/slett', '/timelister/fil', '/brukere/ny', url]) assert.equal((await pc('POST', u, { data })).status, 403, u);
  for (const x of ['Bearer ' + nokkel.slice(1), 'Bearer ' + hash, 'Basic x', 'Bearer ']) assert.equal((await call('POST', '/ddd/fil', { data, headers: { authorization: x } })).status, 401);
  assert.ok(!fs.readdirSync(dir).some(f => fs.readFileSync(path.join(dir, f), 'latin1').includes(nokkel)), 'nøkkelen lagres ikke');
  const mapper = (await call('GET', '/ddd/mapper', { cookie: admin })).text, id = mapper.match(/koble-fra"[^>]*><input type="hidden" name="id" value="(\d+)"/)[1]; assert.equal(mapper.match(/Koblet til /g).length, 1);
  assert.equal((await call('POST', '/ddd/koble-fra', { cookie: admin, form: { id } })).status, 200); assert.equal((await pc('POST', '/ddd/fil', { data })).status, 401);
  // Mister kontoen administratorrollen, stopper også PC-en.
  await call('POST', '/brukere/rolle', { cookie: admin, form: { id: await idOf(admin, 'pc@eksempel.no') } });
  assert.equal((await call('POST', url, { cookie: bruker })).status, 200); assert.equal((await pc('GET', '/ddd/enhet')).status, 200);
  await call('POST', '/brukere/rolle', { cookie: admin, form: { id: await idOf(admin, 'pc@eksempel.no') } }); assert.equal((await pc('GET', '/ddd/enhet')).status, 401);
  await call('POST', '/ddd/slett', { cookie: admin, form: { mappe: 'Per Pcsen' } });
});

test('bilkostnader regnes riktig', () => {
  const v = { leasing: 15000, forsikring: 5000, avgifter: 1000, annet: 4000, km: 8000, forbruk: 3, dieselpris: 20, dekk: 0.25, service: 0.5, bom: 9000, sjafor: 60000 };
  assert.deepEqual(regnKalkyle(v), { fast: 25000, diesel: 48000, dekk: 2000, service: 4000, bom: 9000, bil: 88000, sjafor: 60000, sum: 148000, bilPerKm: 11, sumPerKm: 18.5 });
  assert.equal(regnKalkyle({}).sum, 0); assert.equal(regnKalkyle({ leasing: 1 }).bilPerKm, null, 'deler ikke på null km');
  assert.equal(regnKalkyle({ ...v, tralle: 3000 }).fast, 28000, 'tralle er en fast kostnad'); assert.equal(fasteBelop({ leasing: 2000, tralle: 3000 }, 0).sum, 5000);
  assert.equal(regnKalkyle({ ...v, diett: 4000 }).sjafor, 64000); assert.equal(regnKalkyle({ ...v, diett: 4000 }).sumPerKm, 19);
  assert.deepEqual(fasteBelop({ forsikring: 5000, sjafor: 40000, diett: 2500, km: 9, dekk: 1 }, 60000), { deler: { forsikring: 5000, sjafor: 40000, diett: 2500 }, sum: 47500, perKm: 9.5 }); assert.equal(fasteBelop(v, 0).perKm, null);
  assert.deepEqual(regnManed({ km: 1000, diesel: 6000, verksted: 1000, bom: 500, fast: 2500, sjafor: 5000 }), { bil: 10000, sum: 15000, bilPerKm: 10, sumPerKm: 15 });
  assert.deepEqual(['18 500,50', '18\u00a0500', '3.2', '', undefined, '-1', '1e3', 'x', '1,2,3', '99999999'].map(lesTall), [18500.5, 18500, 3.2, 0, 0, null, null, null, null, null]);
  assert.deepEqual(['ab12345', ' AB  12345 ', 'ab 1234', 'x', '<b>1', 'BARE ORD'].map(lesReg), ['AB 12345', 'AB 12345', 'AB 1234', null, null, null]);
});

test('fortjeneste er innkjørt minus utgifter', () => {
  const fort = { month: '2027-01', km: 1000, diesel: 6000, verksted: 1000, bom: 500, fast: 2500, sjafor: 5000 };
  assert.deepEqual(utgift({ data: { km: 1000, leasing: 9000 }, months: [fort] }, '2027-01', 4, 12000), { kr: 15000, kilde: 'ført' });
  assert.deepEqual(utgift({ data: { km: 1000, leasing: 9000 }, months: [fort] }, '2027-02', 4, 12000), { kr: 9000, kilde: 'beregnet' });
  assert.deepEqual(utgift({ data: { leasing: 9000 }, months: [] }, '2027-02', 4, 12000), { kr: 4000, kilde: 'felles kostnad' });
  assert.equal(utgift({ data: {}, months: [] }, '2027-02', 0, 12000).kr, null);
  assert.deepEqual(fortjeneste([{ inn: 200, ut: 150 }, { inn: 0, ut: 30 }, { inn: null, ut: 999 }, { inn: 999, ut: null }]), { antall: 2, inn: 200, ut: 180, rest: 20, prosent: 10 });
  assert.equal(fortjeneste([{ inn: 0, ut: 10 }]).prosent, null); assert.equal(fortjeneste([]).antall, 0);
});

test('bilkostnader: bare administrator fører, og tallene lagres', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Kost', 'kost@eksempel.no', 'kost-sitt-passord');
  const hent = (url, cookie = admin) => call('GET', url, { cookie }), send = (url, form, cookie = admin, x) => call('POST', url, { cookie, form, ...x });
  const ren = r => r.text.replace(/[\u00a0\u202f]/g, ' ');
  assert.match((await hent('/')).text, /href="\/kostnader"/); assert.doesNotMatch((await hent('/', bruker)).text, /kostnader/);
  assert.equal((await send('/kostnader/ny', { reg: '<b>' })).status, 400);
  const ny = await send('/kostnader/ny', { reg: 'ab55555' }), url = ny.to; assert.equal(ny.status, 303); assert.match(url, /^\/kostnader\/\d+$/);
  assert.equal((await send('/kostnader/ny', { reg: 'AB 55555' })).to, url, 'samme bil legges ikke inn to ganger');
  // Felles kostnad per km gjelder til bilen har egne tall.

  assert.equal((await send('/kostnader/km', { km: 'x' })).status, 400); assert.equal((await send('/kostnader/km', { km: '1001' })).status, 400); assert.equal((await send('/kostnader/km', { km: '4' }, bruker)).status, 403);
  let o = ren(await send('/kostnader/km', { km: '4,25' })); assert.doesNotMatch(o, /Prising/, 'ingenting hentes fra Prising'); assert.match(o, /Ikke fylt ut<\/td><td colspan="2">4,25 kr \(felles\)/); assert.match(o, /name="km"[^>]*value="4,25"/);
  assert.match(ren(await hent(url)), /den felles kostnaden, 4,25 kr per km/);
  // Bare faste kostnader uten kilometer: summen vises, men den felles kostnaden per km gjelder fortsatt.
  assert.match(ren(await send(url, { forsikring: '1500' })), /den felles kostnaden, 4,25 kr per km/);
  assert.match(ren(await hent('/kostnader')), /AB 55555<\/a><\/td><td>1 500 kr<\/td><td colspan="2">4,25 kr \(felles\)/);
  // Forsikring per km: 1 500 kr i måneden er 18 000 kr i året, delt på 90 000 km er det 0,20 kr.
  for (const aar of ['x', '-1', '1000001', '0,5']) assert.equal((await send('/kostnader/km', { km: '4,25', aar })).status, 400);
  assert.match(ren(await hent('/kostnader')), /<th>Forsikring<\/th><th>Sum per måned<\/th><\/tr>[^]*<td>AB 55555<\/td><td>1 500 kr<\/td><td><strong>1 500 kr<\/strong><\/td><\/tr>/, 'vises uten km i året også');
  assert.match(ren(await send('/kostnader/km', { km: '4,25', aar: '90 000' })), /Ved 90 000 km i året koster hver bil 31 875 kr per måned[^]*<th>Sum per måned<\/th><th>Sum per km<\/th>[^]*<td>AB 55555<\/td><td>1 500 kr<\/td><td><strong>1 500 kr<\/strong><\/td><td>0,20 kr/);
  assert.match(ren(await send(url, { tralle: '2 500' })), /Tralle<\/dt><dd>2 500 kr/); assert.match((await hent(url)).text, /name="tralle"[^>]*value="2500"/);
  await send(url, { forsikring: '1500', sjafor: '30 000', diett: '3000' });
  assert.match(ren(await hent(url)), /Forsikring<\/dt><dd>1 500 kr<\/dd><dt>Lønn<\/dt><dd>30 000 kr<\/dd><dt>Diett<\/dt><dd>3 000 kr<\/dd><dt class="big">Sum per måned<\/dt><dd class="big">34 500 kr<\/dd><dt>Per km ved 90 000 km i året<\/dt><dd>4,60 kr/);
  o = ren(await send('/kostnader/km', { km: '5' })); assert.match(o, /name="aar"[^>]*value="90000"/);
  const tall = { leasing: '15 000', forsikring: '5000', avgifter: '1000', annet: '4000', km: '8000', forbruk: '3', dieselpris: '20', dekk: '0,25', service: '0,5', bom: '9000', sjafor: '60000' };
  let s = await send(url, tall); assert.equal(s.status, 200);
  assert.doesNotMatch(s.text, /den felles kostnaden/); assert.match(ren(s), /Sum per måned<\/dt><dd class="big">148 000 kr/); assert.match(ren(s), /Per km uten sjåfør<\/dt><dd>11,00 kr/); assert.match(ren(s), /Per km med sjåfør<\/dt><dd class="big">18,50 kr/); assert.doesNotMatch(s.text, /Prising/);
  // Feil i ett felt lagrer ingenting, og det du skrev står igjen.
  s = await send(url, { ...tall, leasing: '1', dekk: '"><i>x' }); assert.equal(s.status, 400); assert.match(s.text, /«Dekk, kr per km» må være et tall/); assert.ok(!s.text.includes('<i>x')); assert.match(s.text, /name="leasing"[^>]*value="1"/);
  assert.match((await hent(url)).text, /name="leasing"[^>]*value="15000"/);
  const maned = { maned: '2027-01', km: '10000', diesel: '60000', verksted: '5000', bom: '10000' };
  await send(url, { ...tall, diett: '2000' }); assert.match(ren(await send(url + '/maned', maned)), /<td>62 000 kr<\/td><td><strong>162 000 kr/, 'diett er med i måneden'); await send(url, tall);
  s = await send(url + '/maned', maned); assert.equal(s.status, 200); assert.match(ren(s), /Januar 2027<\/td><td>10 000<\/td><td>25 000 kr/); assert.match(ren(s), /<strong>160 000 kr<\/strong><\/td><td>10,00 kr<\/td><td>16,00 kr/);
  // Endrede faste kostnader endrer ikke måneder som alt er ført.
  await send(url, { ...tall, leasing: '25000' }); s = await hent(url); assert.match(ren(s), /<strong>160 000 kr<\/strong>/);
  await send(url + '/maned', maned); s = await hent(url); assert.match(ren(s), /<strong>170 000 kr<\/strong>/); assert.equal(s.text.match(/Januar 2027<\/td>/g).length, 1, 'samme måned erstattes');
  for (const x of [{ maned: '2027-13' }, { maned: '' }, { km: '-5' }]) assert.equal((await send(url + '/maned', { ...maned, ...x })).status, 400);
  assert.match(ren(await hent('/kostnader')), /AB 55555<\/a><\/td><td>158 000 kr.*Januar 2027: 170 000 kr<\/td><td>17,00 kr/);
  // Innkjørt: januar har ført 170 000 kr, februar bruker beregningen på 158 000 kr.
  const id = url.split('/').pop(), inn = (maned, v, c) => send('/kostnader/innkjort', { maned, ['inn-' + id]: v }, c);
  let p = await inn('2027-01', '200 000'); assert.equal(p.status, 303); assert.match(p.to, /^\/kostnader\?maned=2027-01&lagret=1#innkjort$/);
  p = ren(await hent('/kostnader?maned=2027-01&lagret=1')); assert.match(p, /Innkjørt for januar 2027 er lagret/); assert.match(p, /170 000 kr \(ført\)<\/td><td><strong>30 000 kr/); assert.match(p, /Fortjeneste i januar 2027: 30 000 kr\. Innkjørt 200 000 kr minus utgifter 170 000 kr\. Det er 15 % av/);
  await inn('2027-02', '150000,50'); p = ren(await hent('/kostnader?maned=2027-02')); assert.match(p, /158 000 kr \(beregnet\)/); assert.match(p, /class="err">Underskudd i februar 2027: 8 000 kr/); assert.match(p, /value="150000,5"/);
  p = await inn('2027-02', '"><i>x'); assert.equal(p.status, 400); assert.match(p.text, /Innkjørt for AB 55555 må være et tall/); assert.ok(!p.text.includes('<i>x')); assert.match(p.text, /name="maned" value="2027-02"/);
  assert.equal((await inn('2027-13', '1')).status, 400); assert.equal((await inn('2027-02', '1', bruker)).status, 403);
  await inn('2027-02', ''); p = ren(await hent('/kostnader?maned=2027-02')); assert.doesNotMatch(p, /Underskudd|Fortjeneste i/); assert.match(ren(await hent('/kostnader?maned=2027-01')), /Fortjeneste i januar/, 'andre måneder røres ikke');
  assert.equal((await hent('/kostnader?maned=<i>x')).status, 200); assert.ok(!(await hent('/kostnader?maned=%3Ci%3Ex')).text.includes('<i>x'));
  for (const u of ['/kostnader', url]) { const r = await hent(u, bruker); assert.equal(r.status, 403); assert.ok(!r.text.includes('55555')); }
  for (const u of ['/kostnader/ny', url, url + '/maned', url + '/slett']) assert.equal((await send(u, tall, bruker)).status, 403);
  assert.equal((await send(url + '/slett', {}, admin, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  await stop(); await start(); assert.match(ren(await hent(url)), /<strong>170 000 kr<\/strong>/, 'ligger der etter omstart');
  assert.equal((await send(url + '/slett-maned', { maned: '2027-01' })).status, 200); assert.equal((await send(url + '/slett-maned', { maned: '2027-01' })).status, 404);
  assert.equal((await hent(url + '/slett')).status, 404); assert.equal((await send(url + '/slett', {})).to, '/kostnader');
  assert.equal((await hent(url)).status, 404); assert.ok(!(await hent('/kostnader')).text.includes('55555'));
});

test('bilregnskap: en mappe per bil med innkjørt og diesel', async () => {
  const bil = { data: { km: 1000, forbruk: 3, dieselpris: 20, leasing: 9000 }, months: [], diesel: { '2027-01': 5000 } };
  assert.equal(utgift(bil, '2027-01', 0, 0).kr, 14000); assert.equal(utgift(bil, '2027-02', 0, 0).kr, 15000);
  assert.deepEqual([dieselI(bil, '2027-01'), dieselI(bil, '2027-02'), dieselI({ data: {}, months: [] }, '2027-02')], [{ kr: 5000, kilde: 'egen' }, { kr: 6000, kilde: 'beregnet' }, { kr: null, kilde: '' }]);
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Regn', 'regn@eksempel.no', 'regn-sitt-passord');
  const hent = async (url, cookie = admin) => { const r = await call('GET', url, { cookie }); return { status: r.status, text: r.text.replace(/[\u00a0\u202f]/g, ' ') }; }, send = (url, form, cookie = admin) => call('POST', url, { cookie, form });
  assert.match((await hent('/')).text, /href="\/regnskap"/); assert.doesNotMatch((await hent('/', bruker)).text, /regnskap/i);
  const id = (await send('/kostnader/ny', { reg: 'CD 66666' })).to.split('/').pop(), url = '/regnskap/' + id;
  assert.match((await hent(url)).text, /<td>Januar<\/td>/, 'virker uten tall på bilen');
  await send('/kostnader/' + id, { leasing: '25000', km: '8000', forbruk: '3', dieselpris: '20', sjafor: '60000' }); // 133 000 kr, av det 48 000 kr diesel
  let r = await send(url, { aar: '2027', 'inn-01': '200 000', 'diesel-01': '50000', 'inn-02': '100000', 'diesel-02': '' }); assert.equal(r.status, 303); assert.equal(r.to, `${url}?aar=2027&lagret=1`);
  let s = (await hent(`${url}?aar=2027&lagret=1`)).text; assert.match(s, /Lagret og regnet ut/); assert.match(s, /name="diesel-01"[^>]*value="50000"/); assert.match(s, /name="diesel-02"[^>]*value="48000"><small>Beregnet/); assert.match(s, /name="diesel-01"[^>]*><small><strong>Endret/);
  assert.match(s, /<td>85 000 kr<\/td><td>135 000 kr<\/td><td><strong>65 000 kr/); assert.match(s, /<td>133 000 kr<\/td><td><strong class="off">−33 000 kr/);
  assert.match(s, /<strong>300 000 kr<\/strong><\/td><td><strong>98 000 kr<\/strong><\/td><td><strong>170 000 kr<\/strong><\/td><td><strong>268 000 kr<\/strong><\/td><td><strong>32 000 kr/); assert.match(s, /Fortjeneste så langt i 2027: 32 000 kr/);
  assert.match((await hent('/regnskap?aar=2027')).text, /CD 66666<\/h2><p>Fortjeneste: <strong>32 000 kr<\/strong><\/p><p class="muted">2 måneder ført i 2027/); assert.match((await hent('/regnskap?aar=2028')).text, /Ingen innkjørte beløp i 2028/);
  assert.match((await hent('/kostnader?maned=2027-01')).text, /135 000 kr \(beregnet\)<\/td><td><strong>65 000 kr/, 'samme tall i Bilkostnader');
  r = await send(url, { aar: '2027', 'inn-01': '1', 'diesel-03': '"><i>x' }); assert.equal(r.status, 400); assert.match(r.text, /Drivstoff i mars 2027 må være et tall/); assert.ok(!r.text.includes('<i>x')); assert.match((await hent(url + '?aar=2027')).text, /name="inn-01"[^>]*value="200000"/, 'ingenting lagres ved feil');
  assert.equal((await send(url, { aar: 'x' })).status, 400); assert.equal((await hent('/regnskap/999999')).status, 404);
  for (const u of ['/regnskap', url]) assert.equal((await hent(u, bruker)).status, 403); assert.equal((await send(url, { aar: '2027', 'inn-01': '1' }, bruker)).status, 403);
  // Et urørt drivstoffbeløp lagres ikke, så det følger dieselprisen. Et endret beløp står fast.
  await send(url, { aar: '2027', 'diesel-01': '50000', 'diesel-02': '48000' }); await send('/kostnader/' + id, { leasing: '25000', km: '8000', forbruk: '3', dieselpris: '10', sjafor: '60000' });
  s = (await hent(url + '?aar=2027')).text; assert.match(s, /name="diesel-01"[^>]*value="50000"/); assert.match(s, /name="diesel-02"[^>]*value="24000"><small>Beregnet/); await send('/kostnader/' + id, { leasing: '25000', km: '8000', forbruk: '3', dieselpris: '20', sjafor: '60000' });
  // En ført måned bruker det som er ført, og diesel kan da ikke skrives over her.
  await send(`/kostnader/${id}/maned`, { maned: '2027-03', km: '7000', diesel: '41000', verksted: '0', bom: '0' }); s = (await hent(url + '?aar=2027')).text; assert.match(s, /41 000 kr \(ført\)/); assert.doesNotMatch(s, /name="diesel-03"/);
  await send(url, { aar: '2027', 'diesel-01': '' }); assert.match((await hent(url + '?aar=2027')).text, /<strong>67 000 kr/, 'tomt felt gir beregnet diesel');
  await stop(); await start(); assert.match((await hent(url + '?aar=2027')).text, /name="inn-01"[^>]*value="200000"/);
  await send(`/kostnader/${id}/slett`, {}); assert.equal((await hent(url)).status, 404);
});

// En oppdiktet avregning, bygd opp som de ekte: tekstbiter i tegnerekkefølge, noen med kerning og oktale tegn.
function lagAvregning({ nr = '1', dato = '28.02.2031', turer, sumBil, mva = 0, total, pakk = false }) {
  const kr = n => { const [a, b] = Math.abs(n).toFixed(2).split('.'); return a.replace(/\B(?=(\d{3})+$)/g, '.') + ',' + b + (n < 0 ? '-' : ''); };
  const biter = ['AVREGNING', 'Avregningsnr', nr, 'Avregningsdato', dato, 'Leverand'], sum = {};
  for (const [bil, ...linjer] of turer) {
    biter.push('Tur', 'Avg.', 'BYEN', '01.02.2031', 'Tr.middel', ...(bil ? [bil] : []), 'Ref.', 'Ant KM', '100');
    for (const l of linjer) biter.push('TILLEGG (X)', '1,00', kr(l), 'F');
    const s = linjer.reduce((a, b) => a + b, 0); sum[bil] = (sum[bil] || 0) + s; biter.push(kr(s), 'Sum');
  }
  for (const [bil, s] of Object.entries(sumBil || sum)) if (bil) biter.push('Sum Bil', bil, kr(s));
  const n = total ?? Object.values(sum).reduce((a, b) => a + b, 0);
  biter.push('TOTALT DENNE AVREGNING', 'Pliktig (P)', 'NOK', 'NOK', kr(n), 'NOK', kr(mva), 'NOK', kr(n + mva), kr(0), 'AVREGNET HITTIL I ', 'NOK', kr(9e6));
  const inn = Buffer.from('BT\n' + biter.map((b, i) => { const e = b.replace(/[()]/g, c => '\\0' + c.charCodeAt(0).toString(8)); return i % 2 ? `(${e}) Tj` : `[ (${e.slice(0, 1)}) -3 (${e.slice(1)}) 0 ] TJ [ <006E> 0 ] TJ`; }).join('\n') + '\nET\n', 'latin1');
  const data = pakk ? require('node:zlib').deflateSync(inn) : inn;
  return Buffer.concat([Buffer.from(`%PDF-1.3\n4 0 obj\n<<\n/Length ${data.length}\n${pakk ? '/Filter /FlateDecode\n' : ''}>>\nstream\n`), data, Buffer.from('\nendstream\nendobj\n%%EOF')]);
}

test('avregning: leser beløp per bil og stopper når summene ikke stemmer', () => {
  const turer = [['EF11111', 1000, 250.5], ['EF11111', 2000, -500], ['EF22222', 7000]];
  for (const pakk of [false, true]) assert.deepEqual(lesAvregning(lagAvregning({ nr: '77', turer, pakk })),
    { nr: '77', dato: '2031-02-28', maned: '2031-02', biler: [{ reg: 'EF11111', belop: 2750.5 }, { reg: 'EF22222', belop: 7000 }], uten: 0, total: 9750.5 });
  assert.deepEqual(lesAvregning(lagAvregning({ turer: [['', 1234.56]], mva: 300 })), { nr: '1', dato: '2031-02-28', maned: '2031-02', biler: [], uten: 1234.56, total: 1234.56 });
  assert.throws(() => lesAvregning(lagAvregning({ turer, total: 9999 })), /stemmer ikke/); assert.throws(() => lesAvregning(lagAvregning({ turer, sumBil: { EF11111: 2750.5, EF22222: 7001 } })), /stemmer ikke/);
  assert.throws(() => lesAvregning(lagAvregning({ turer, sumBil: { EF11111: 2750.5 } })), /stemmer ikke/);
  assert.throws(() => lesAvregning(Buffer.from('%PDF-1.3 bare bilder')), /skannet/); assert.throws(() => lesAvregning(Buffer.from('hei')), /ikke en PDF/);
  assert.throws(() => lesAvregning(lagAvregning({ dato: 'i går', turer })), /Kjenner ikke/);
  assert.deepEqual(del(100, 3), [33.33, 33.33, 33.34]); assert.deepEqual(del(-1, 2), [-0.5, -0.5]);
});

test('avregning: godkjennes før beløpene legges på bilene, og kan angres', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Avr', 'avr@eksempel.no', 'avr-sitt-passord'), base = '/regnskap/avregning';
  const hent = async (url, cookie = admin) => { const r = await call('GET', url, { cookie }); return { ...r, text: r.text.replace(/[\u00a0\u202f]/g, ' ') }; }, send = async (url, form = {}, cookie = admin) => { const r = await call('POST', url, { cookie, form }); return { ...r, text: r.text.replace(/[\u00a0\u202f]/g, ' ') }; };
  const last = (data, navn = 'Avr-1.pdf', cookie = admin) => call('POST', base + '/fil', { cookie, data, headers: { 'x-navn': encodeURIComponent(navn) } });
  const [a, b] = [(await send('/kostnader/ny', { reg: 'EF 11111' })).to, (await send('/kostnader/ny', { reg: 'EF 22222' })).to].map(x => x.split('/').pop());
  const inn = async (id, mm = '02') => (await hent(`/regnskap/${id}?aar=2031`)).text.match(new RegExp(`name="inn-${mm}"[^>]*value="([^"]*)"`))[1];
  await send('/regnskap/' + a, { aar: '2031', 'inn-02': '100' });
  const fil = lagAvregning({ nr: '501', turer: [['EF11111', 2750.5], ['EF22222', 7000], ['EF99999', 40]] });
  assert.equal((await last(fil)).status, 200); let r = await last(fil, 'kopi.pdf'); assert.equal(r.status, 409); assert.match(r.text, /501 ligger her fra før/);
  assert.equal((await last(fil, 'x.exe')).status, 400); assert.equal((await last(Buffer.from('%PDF-'), 'skann.pdf')).status, 400);
  let s = (await hent(base)).text; const id = s.match(/avregning\/(\d+)\/godkjenn/)[1];
  assert.match(s, /EF 11111<\/td><td>2 750,50 kr<\/td><td><label[^>]*>Du har ført 100 kr fra før.*Bytt til 2 750,50 kr.*Legg sammen: 2 850,50 kr.*Behold 100 kr/); assert.match(s, /EF99999<\/td><td>40 kr<\/td><td><span class="off">Ikke i Bilkostnader/); assert.match((await hent('/regnskap')).text, /1 venter på godkjenning/);
  assert.equal(await inn(b), '', 'ingenting legges inn før godkjenning');
  r = await send(`${base}/${id}/godkjenn`); assert.equal(r.status, 400); assert.match(r.text, /EF 11111 har et annet beløp i februar 2031/); assert.deepEqual([await inn(a), await inn(b)], ['100', ''], 'ingenting endres uten valg');
  // Bytt og behold kan angres. Et likt beløp telles bare én gang.
  await send(`${base}/${id}/godkjenn`, { 'valg-EF11111': 'erstatt' }); assert.deepEqual([await inn(a), await inn(b)], ['2750,5', '7000']); await send(`${base}/${id}/angre`); assert.deepEqual([await inn(a), await inn(b)], ['100', '']);
  r = await send(`${base}/${id}/godkjenn`, { 'valg-EF11111': 'behold' }); assert.match(r.text, /Ikke lagt inn: 2 790,50 kr/); await send(`${base}/${id}/angre`); assert.equal(await inn(a), '100');
  await send('/regnskap/' + b, { aar: '2031', 'inn-02': '7 000' }); assert.match((await hent(base)).text, /Står der fra før. Telles bare én gang/);
  await send(`${base}/${id}/godkjenn`, { 'valg-EF11111': 'behold' }); assert.equal(await inn(b), '7000'); await send(`${base}/${id}/angre`); assert.equal(await inn(b), '7000'); await send('/regnskap/' + b, { aar: '2031', 'inn-02': '' });
  r = await send(`${base}/${id}/godkjenn`, { 'valg-EF11111': 'legg' }); assert.match(r.text, /501 er lagt inn på 2 biler/); assert.match(r.text, /Ikke lagt inn: 40 kr/); assert.deepEqual([await inn(a), await inn(b)], ['2850,5', '7000']);
  assert.equal((await send(`${base}/${id}/godkjenn`)).status, 409); assert.equal((await send(`${base}/${id}/fjern`)).status, 409); assert.equal(await inn(b), '7000');
  assert.match((await hent(`/regnskap/${b}?aar=2031`)).text, /Avregninger 2031<\/h2>.*Avr-1\.pdf<\/a><span class="muted">Februar 2031<\/span><strong>7 000 kr/); assert.doesNotMatch((await hent(`/regnskap/${b}?aar=2030`)).text, /Avr-1\.pdf/);
  r = await hent(`${base}/${id}/fil`); assert.deepEqual(r.raw, fil); assert.match(r.headers['content-disposition'], /^attachment/);
  // Beløp uten bil krever et valg, og legges til det som står der fra før.
  await last(lagAvregning({ nr: '502', turer: [['', 100.01]] }), 'Maut.pdf'); const id2 = (await hent(base)).text.match(/avregning\/(\d+)\/godkjenn/)[1];
  r = await send(`${base}/${id2}/godkjenn`); assert.equal(r.status, 400); assert.match(r.text, /Velg hvor beløpet uten bil/);
  await send(`${base}/${id2}/godkjenn`, { uten: b }); assert.equal(await inn(b), '7100,01'); await send(`${base}/${id2}/angre`); assert.equal(await inn(b), '7000');
  // Deles bare på biler med innkjørt den måneden.
  await send('/regnskap/' + a, { aar: '2031', 'inn-02': '' }); r = await send(`${base}/${id2}/godkjenn`, { uten: 'del' }); assert.match(r.text, /lagt inn på 1 bil\./); assert.deepEqual([await inn(a), await inn(b)], ['', '7100,01']); await send(`${base}/${id2}/angre`);
  await send('/regnskap/' + a, { aar: '2031', 'inn-02': '2 850,50' }); r = await send(`${base}/${id2}/godkjenn`, { uten: 'del' }); assert.match(r.text, /lagt inn på 2 biler/); assert.deepEqual([await inn(a), await inn(b)], ['2900,5', '7050,01']); await send(`${base}/${id2}/angre`);
  await last(lagAvregning({ nr: '503', dato: '15.07.2032', turer: [['', 10]] }), 'Tom.pdf'); const id3 = (await hent(base)).text.match(/<h2>Avregning 503[\s\S]*?avregning\/(\d+)\/godkjenn/)[1]; r = await send(`${base}/${id3}/godkjenn`, { uten: 'del' }); assert.equal(r.status, 400); assert.match(r.text, /Ingen biler har innkjørt i juli 2032/); await send(`${base}/${id3}/fjern`);
  assert.match((await send(`${base}/${id2}/fjern`)).text, /502 er fjernet/);
  await stop(); await start(); await send(`${base}/${id}/angre`); assert.deepEqual([await inn(a), await inn(b)], ['100', '']); assert.equal((await send(`${base}/${id}/angre`)).status, 409);
  for (const u of [base, `${base}/${id}/fil`]) assert.equal((await hent(u, bruker)).status, 403); assert.equal((await last(fil, 'a.pdf', bruker)).status, 403); assert.equal((await send(`${base}/${id}/godkjenn`, {}, bruker)).status, 403);
  assert.equal((await call('GET', base)).to, '/logg-inn'); assert.equal((await hent(`${base}/999/fil`)).status, 404); assert.equal((await hent(`${base}/${id}/angre`)).status, 404);
  await send(`${base}/${id}/fjern`); for (const x of [a, b]) await send(`/kostnader/${x}/slett`);
});

test('bilregnskap: tomme år før det første med innkjørt vises ikke', async () => {
  const admin = (await login(ADMIN, PW)).cookie, send = (url, form = {}) => call('POST', url, { cookie: admin, form }), nå = new Date(clock).getFullYear();
  const id = (await send('/kostnader/ny', { reg: 'EF 77777' })).to.split('/').pop();
  const år = async (url, aar) => [...(await call('GET', `${url}?aar=${aar}`, { cookie: admin })).text.match(/aria-label="Velg år">([\s\S]*?)<\/nav>/)[1].matchAll(/>(\d{4})</g)].map(m => Number(m[1]));
  await send('/regnskap/' + id, { aar: '2011', 'inn-03': '500' });
  for (const url of ['/regnskap', '/regnskap/' + id]) { assert.deepEqual(await år(url, 2012), [2011, 2012, 2013]); assert.deepEqual(await år(url, 2011), [2011, 2012]); assert.deepEqual(await år(url, nå + 1), [nå, nå + 1, nå + 2]); }
  await send(`/kostnader/${id}/slett`); assert.ok(!(await år('/regnskap', 2012)).includes(2011));
});

test('bilregnskap: lønn og alle bilene i én sum', async () => {
  const admin = (await login(ADMIN, PW)).cookie, send = (url, form = {}) => call('POST', url, { cookie: admin, form });
  const vis = async (url, aar) => (await call('GET', `${url}?aar=${aar}`, { cookie: admin })).text.replace(/[\s\u00a0\u202f]|&nbsp;/g, '');
  const ids = [];
  for (const [reg, leasing] of [['EF 77778', '10000'], ['EF 77779', '15000']]) { const id = (await send('/kostnader/ny', { reg })).to.split('/').pop(); ids.push(id); await send('/kostnader/' + id, { leasing, km: '1000' }); }
  await send('/regnskap/' + ids[0], { aar: '2013', 'inn-03': '50000', 'inn-04': '40000' });
  await send('/regnskap/' + ids[1], { aar: '2013', 'inn-04': '30000' });
  // Uten lønn: 120 000 inn og 35 000 ut. Med 10 000 i lønn og 20 % i to måneder går det 24 000 til.
  assert.ok((await vis('/regnskap/samlet', 2013)).includes('<strong>85000kr</strong>'));
  assert.equal((await send('/regnskap/samlet', { aar: '2013', pay: '10000', social: '20' })).to, '/regnskap/samlet?aar=2013&lagret=1');
  const side = await vis('/regnskap/samlet', 2013);
  for (const s of ['120000kr', '35000kr', '24000kr', '59000kr', '61000kr']) assert.ok(side.includes(`<strong>${s}</strong>`) || side.includes(`<td>${s}</td>`), s);
  assert.ok((await vis('/regnskap', 2013)).includes('61000kr'));
  // Lønnen gjelder årene etter, men ikke årene før. Et år uten innkjørt får ingen lønn trukket fra.
  assert.ok((await vis('/regnskap/samlet', 2014)).includes('value="10000"')); assert.ok(!(await vis('/regnskap/samlet', 2014)).includes('24000kr'));
  assert.ok(!(await vis('/regnskap/samlet', 2012)).includes('value="10000"'));
  for (const feil of [{ pay: 'abc', social: '20' }, { pay: '1', social: '101' }]) assert.equal((await send('/regnskap/samlet', { aar: '2013', ...feil })).status, 400);
  assert.ok((await vis('/regnskap/samlet', 2013)).includes('value="10000"'));
  // Regnskapshonorar og revisjon trekkes fra én gang for hele året, og følger ikke med til andre år.
  const aarlig = (aar, honorar, revisjon) => send('/regnskap/samlet/aarlig', { aar, honorar, revisjon });
  assert.equal((await aarlig('2013', '1 500,50', '499,50')).to, '/regnskap/samlet?aar=2013&lagret=1');
  const med = await vis('/regnskap/samlet', 2013);
  for (const s of ['<td>Regnskapshonorar</td><td>–</td><td>1501kr</td>', '<td>Revisjon</td><td>–</td><td>500kr</td>', 'heleåret</td><td>–</td><td>–</td><td>–</td><td>2000kr</td>', '<strong>61000kr</strong></td><td><strong>59000kr</strong></td></tr></tbody>', 'value="1500,5"', 'value="499,5"']) assert.ok(med.includes(s), s);
  assert.ok((await vis('/regnskap', 2013)).includes('59000kr')); assert.ok(!(await vis('/regnskap/samlet', 2014)).includes('value="1500,5"'));
  // Et år uten innkjørt får ikke beløpet trukket fra.
  await aarlig('2012', '700', ''); assert.ok(!(await vis('/regnskap/samlet', 2012)).includes('<td>700kr</td>')); await aarlig('2012', '', '');
  const feil = await aarlig('2013', '10', 'abc'); assert.equal(feil.status, 400); assert.match(feil.text, /Revisjonen må være et tall/); assert.ok(feil.text.includes('value="abc"'));
  assert.ok((await vis('/regnskap/samlet', 2013)).includes('value="1500,5"'));
  const annen = await activeUser(admin, 'Honorar', 'honorar@eksempel.no', 'honorar-sitt-passord'); assert.equal((await call('POST', '/regnskap/samlet/aarlig', { cookie: annen, form: { aar: '2013', honorar: '1' } })).status, 403);
  await aarlig('2013', '', ''); assert.ok((await vis('/regnskap/samlet', 2013)).includes('<strong>61000kr</strong></td></tr></tbody>'));
  for (const id of ids) await send(`/kostnader/${id}/slett`);
  await send('/regnskap/samlet', { aar: '2013', pay: '0', social: '0' });
});

test('avregning: beløp på et tidligere registreringsnummer legges på bilen slik den heter nå', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Skilt', 'skilt@eksempel.no', 'skilt-sitt-passord'), base = '/regnskap/avregning', ren = r => ({ ...r, text: r.text.replace(/[\u00a0\u202f]/g, ' ') });
  const send = async (url, form = {}, cookie = admin) => ren(await call('POST', url, { cookie, form })), hent = async url => ren(await call('GET', url, { cookie: admin }));
  const [a, b] = [(await send('/kostnader/ny', { reg: 'EF 44441' })).to, (await send('/kostnader/ny', { reg: 'EF 44442' })).to].map(x => x.split('/').pop());
  await call('POST', base + '/fil', { cookie: admin, data: lagAvregning({ nr: '701', dato: '31.03.2033', turer: [['EF44440', 500], ['EF44441', 20], ['EF44442', 7]] }), headers: { 'x-navn': 'a.pdf' } });
  const id = (await hent(base)).text.match(/<h2>Avregning 701[\s\S]*?avregning\/(\d+)\/godkjenn/)[1]; assert.match((await hent(base)).text, /EF44440<\/td><td>500 kr<\/td><td><span class="off">Ikke i Bilkostnader/);
  // Nummeret må være gyldig og kan ikke høre til to biler.
  for (const former of ['!', 'EF 44441', 'EF 44442']) assert.equal((await send(`/kostnader/${a}/tidligere`, { former })).status, 400);
  assert.equal((await send(`/kostnader/${a}/tidligere`, { former: 'EF44440' }, bruker)).status, 403); assert.match((await send(`/kostnader/${a}/tidligere`, { former: 'ef44440' })).text, /EF 44440 legges nå på EF 44441/); assert.match((await send(`/kostnader/${b}/tidligere`, { former: 'EF 44440' })).text, /hører til EF 44441 fra før/);
  assert.match((await hent(base)).text, /EF 44441 <span class="muted">\(før EF44440\)<\/span><\/td><td>520 kr/);
  let r = await send(`${base}/${id}/godkjenn`); assert.match(r.text, /701 er lagt inn på 2 biler/); assert.doesNotMatch(r.text, /Ikke lagt inn/); assert.match((await hent(`/regnskap/${a}?aar=2033`)).text, /name="inn-03"[^>]*value="520"/);
  await send(`${base}/${id}/angre`); await send(`${base}/${id}/fjern`); assert.match((await send(`/kostnader/${a}/tidligere`, { former: '' })).text, /er fjernet/); for (const x of [a, b]) await send(`/kostnader/${x}/slett`);
});

test('avregning: hentes fra e-posten uten å endre noe der, og én gang', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Epost', 'epost@eksempel.no', 'epost-sitt-passord'), base = '/regnskap/avregning';
  const side = async () => (await call('GET', base, { cookie: admin })).text, gjor = (what, form = {}, cookie = admin) => call('POST', `${base}/epost/${what}`, { cookie, form });
  const client = '11111111-2222-3333-4444-555555555555', tenant = '66666666-7777-8888-9999-000000000000';
  const ms = { kall: [], token: 'nei', refresh: 'r1', graf: 200, mapper: [{ id: 'M/1=' }], post: { a: [['Avr 601.pdf', lagAvregning({ nr: '601', turer: [['EF33333', 500]] })], ['logo.png', Buffer.from('x')]], b: [['skann.pdf', Buffer.from('%PDF-1.4')]] } };
  falskPost = async (url, o = {}) => {
    const u = decodeURIComponent(url), json = (d, status = 200) => new Response(JSON.stringify(d), { status }), f = o.body && Object.fromEntries(o.body);
    ms.kall.push({ u, f, auth: o.headers?.Authorization });

    if (u.endsWith('/token')) {
      if (ms.token !== 'ok') return json({ error: 'invalid_grant', error_codes: [70000] }, 400);
      if (f.grant_type === 'refresh_token') assert.equal(f.refresh_token, ms.refresh, 'bruker alltid den nyeste nøkkelen');
      else { assert.equal(require('node:crypto').createHash('sha256').update(f.code_verifier).digest('base64url'), ms.bevis); assert.equal(f.redirect_uri, ms.retur); assert.equal(f.client_secret, undefined); }
      ms.refresh += 'x'; return json({ access_token: 'a1', refresh_token: ms.refresh });
    }
    assert.equal(o.method ?? 'GET', 'GET', 'e-posten blir bare lest'); assert.equal(o.headers.Authorization, 'Bearer a1');
    if (ms.graf !== 200) return json({}, ms.graf);
    if (u.includes('/mailFolders?')) return json({ value: ms.mapper });
    if (u.includes('/messages?')) return json({ value: Object.keys(ms.post).slice(0, 1).map(id => ({ id })), '@odata.nextLink': 'https://graph.microsoft.com/v1.0/side2' });
    if (u.endsWith('/side2')) return json({ value: Object.keys(ms.post).slice(1).map(id => ({ id })), '@odata.nextLink': 'https://ond.no/side3' });
    const [, id, nr] = u.match(/messages\/(\w+)\/attachments(?:\/(\d+)\/\$value)?/);
    return nr ? new Response(ms.post[id][nr][1]) : json({ value: ms.post[id].map(([name, d], i) => ({ id: String(i), name, size: d.length })) });
  };
  assert.match(await side(), /Koble til e-posten/); assert.equal(server.checkMail(), null, 'ingenting hentes før tilgangen er gitt'); assert.equal((await gjor('hent')).status, 400);
  for (const [c, t] of [['x', tenant], [client, '../ond']]) assert.equal((await gjor('koble', { client: c, tenant: t })).status, 400);
  const svar = (q, cookie = admin) => call('GET', `${base}/epost/svar?${new URLSearchParams(q)}`, { cookie });
  const koble = async () => { const t = (await gjor('koble', { client, tenant })).text, q = new URL(t.match(/href="(https:\/\/login\.microsoftonline\.com\/[^"]+)"/)[1].replaceAll('&amp;', '&')); ms.bevis = q.searchParams.get('code_challenge'); ms.retur = q.searchParams.get('redirect_uri'); return q; };
  let r, q = await koble(), state = q.searchParams.get('state');
  assert.equal(q.pathname, `/${tenant}/oauth2/v2.0/authorize`); assert.equal(q.searchParams.get('scope'), 'offline_access https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/Mail.Send'); assert.equal(q.searchParams.get('client_id'), client); assert.match(ms.retur, /^https:\/\/[^/]+\/regnskap\/avregning\/epost\/svar$/);
  // Et svar som ikke hører til innloggingen, gir ingenting, og et svar gjelder bare én gang.
  assert.equal((await svar({ code: 'k', state: 'feil' })).status, 400); assert.equal((await svar({ code: 'k' })).status, 400); assert.equal(ms.kall.length, 0);
  assert.equal((await svar({ code: 'k', state }, bruker)).status, 403); assert.equal((await svar({ code: 'k', state }, '')).status, 303); assert.equal(ms.kall.length, 0);
  assert.match((await svar({ error: 'access_denied', state })).text, /avslått/); assert.match((await svar({ code: 'k', state })).text, /utløpt/);
  state = (await koble()).searchParams.get('state'); assert.match((await svar({ code: 'k', state })).text, /feil 70000/);
  ms.token = 'ok'; const godta = async () => svar({ code: 'k', state: (await koble()).searchParams.get('state') });
  r = await godta(); assert.equal(r.status, 303); assert.equal(r.to, base); r = { text: await side() }; assert.match(r.text, /Koblet til\./); assert.match(r.text, /Avregning 601/); assert.match(r.text, /<li>skann\.pdf: Filen er et skannet bilde/);

  assert.ok(ms.kall.some(k => k.u.includes("displayName eq 'Avregning'"))); assert.ok(!ms.kall.some(k => k.u.includes('ond.no')), 'følger ikke lenker ut av Microsoft'); assert.ok(!(await side()).includes(ms.refresh));
  // Samme e-post hentes ikke igjen, og en avregning som ligger der fra før, gir ingen feil.
  const lest = () => ms.kall.filter(k => k.u.includes('/$value')).length, n = lest(); ms.post.c = [['kopi.pdf', ms.post.a[0][1]]];
  r = await gjor('hent'); assert.match(r.text, /Ingen nye avregninger/); assert.doesNotMatch(r.text, /kopi\.pdf/); assert.equal(lest(), n + 1); assert.doesNotMatch((await gjor('skjul')).text, /skann\.pdf/);
  await stop(); await start(); ms.post.d = [['Avr 602.pdf', lagAvregning({ nr: '602', turer: [['EF33333', 5]] })]]; assert.deepEqual(await Promise.all([server.checkMail(), server.checkMail()]), [{ nye: 1 }, { nye: 1 }]); assert.match(await side(), /Avregning 602/);
  ms.graf = 503; assert.deepEqual(await server.checkMail(), { error: 'Fikk ikke lest e-posten (feil 503).' }); assert.match(await side(), /feil 503/); ms.graf = 200; ms.mapper = []; assert.match((await gjor('hent')).text, /Fant ikke mappen/); ms.mapper = [{ id: 'M' }]; await gjor('hent'); assert.doesNotMatch(await side(), /Fant ikke mappen/);
  ms.token = 'ut'; assert.match((await gjor('hent')).text, /utløpt eller trukket tilbake/); assert.match(await side(), /Koble til e-posten/); assert.equal(server.checkMail(), null);
  ms.token = 'ok'; await koble(); assert.match((await gjor('avbryt')).text, /Koble til e-posten/); await godta(); assert.match((await gjor('fra')).text, /koblet fra/); assert.equal(server.checkMail(), null);
  for (const w of ['koble', 'hent', 'fra']) assert.equal((await gjor(w, {}, bruker)).status, 403);
  for (const [, id] of [...(await side()).matchAll(/avregning\/(\d+)\/fjern/g)]) await call('POST', `${base}/${id}/fjern`, { cookie: admin, form: {} });
  falskPost = null;
});

// En oppdiktet Excel-fil: en zip med delte tekster og ett ark, slik rapportene er bygd opp.
function lagXlsx(rader) {
  const zlib = require('node:zlib'), tekster = [], esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;'), kol = i => (i > 25 ? 'A' : '') + String.fromCharCode(65 + i % 26);
  const ark = `<worksheet><sheetData>${rader.map((r, y) => `<row r="${y + 1}">${r.map((v, i) => v === '' ? `<c r="${kol(i)}${y + 1}"/>` : typeof v === 'number' ? `<c r="${kol(i)}${y + 1}"><v>${v}</v></c>` : `<c r="${kol(i)}${y + 1}" t="s"><v>${tekster.push(v) - 1}</v></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const filer = [['xl/worksheets/sheet1.xml', ark], ['xl/sharedStrings.xml', `<sst>${tekster.map(t => `<si><t>${esc(t)}</t></si>`).join('')}</sst>`]], lokale = [], liste = [];
  let pos = 0;
  for (const [navn, innhold] of filer) {
    const data = zlib.deflateRawSync(Buffer.from(innhold)), l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt16LE(navn.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt16LE(navn.length, 28); c.writeUInt32LE(pos, 42);
    lokale.push(l, Buffer.from(navn), data); liste.push(c, Buffer.from(navn)); pos += 30 + navn.length + data.length;
  }
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(2, 8); e.writeUInt16LE(2, 10); e.writeUInt32LE(pos, 16);
  return Buffer.concat([...lokale, ...liste, e]);
}
const HODE = ['Fakturanummer', 'Kortnavn', 'Bilregnummer', 'Kortnummer', 'Trans dato', 'Sted', 'Varetekst', 'Antall liter', 'Netto_linjebeløp', 'Linjebeløp_ink_MVA', 'Valuta'];
const dagNr = (y, m, d, t = 0.5) => (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5 + t;

test('drivstoff: leser kjøpsrapporter, og kjenner igjen samme fylling i arkivet', () => {
  const linje = ['900', '', 'EF 66661', '1234567890123456789', dagNr(2032, 2, 3, 0.4034722), 'Stasjon & Co', 'Blank Diesel, Liter', 100.5, 1500, 1875, 'NOK'];
  const a = lesFyllinger(lagXlsx([HODE, linje, linje, [...linje.slice(0, 6), 'Bilvask', '', 80, 100, 'NOK']]));
  assert.equal(a.andre, 1); assert.equal(a.fyllinger.length, 2); assert.notEqual(a.fyllinger[0].nokkel, a.fyllinger[1].nokkel, 'to like linjer er to fyllinger');
  const { nokkel, ...x } = a.fyllinger[0]; assert.deepEqual(x, { type: 'drivstoff', faktura: '900', kort: '1234567890123456789', reg: 'EF66661', dag: '2032-02-03', vare: 'Blank Diesel, Liter', sted: 'Stasjon & Co', liter: 100.5, netto: 1500, brutto: 1875, valuta: 'NOK' });
  // Arkivet har andre overskrifter, og bilnummeret under saldo.
  const arkiv = lesFyllinger(lagXlsx([['Fakturanummer', 'Inngående saldo', 'Sluttsaldo', 'Kortnummer', 'Trans dato', 'Sted', 'Beskrivelse', 'Antall liter', 'Netto_linjebeløp', 'Linjebeløp_ink_MVA', 'Valuta'], ['900', 'Firma AS', 'EF66661', ...linje.slice(3, 7), 100.50000000000001, 1500, 1875, 'NOK']]));
  assert.equal(arkiv.fyllinger[0].nokkel, nokkel); assert.equal(arkiv.fyllinger[0].reg, 'EF66661');
  assert.throws(() => lesFyllinger(Buffer.from('hei')), /ikke en Excel-fil/); assert.throws(() => lesFyllinger(lagXlsx([['Navn'], ['x']])), /Kjenner ikke/);
  assert.throws(() => lesFyllinger(lagXlsx([HODE, [...linje.slice(0, 4), 'i går', ...linje.slice(5)]])), /mangler dato/);
});

test('drivstoff: fordeles på bil og måned etter godkjenning, og kan angres', async () => {
  const admin = (await login(ADMIN, PW)).cookie, bruker = await activeUser(admin, 'Driv', 'driv@eksempel.no', 'driv-sitt-passord'), base = '/regnskap/drivstoff', rens = r => ({ ...r, text: r.text.replace(/[\u00a0\u202f]/g, ' ') });
  const hent = async (url, cookie = admin) => rens(await call('GET', url, { cookie })), send = async (url, form = {}, cookie = admin) => rens(await call('POST', url, { cookie, form })), last = (rader, cookie = admin) => call('POST', base + '/fil', { cookie, data: lagXlsx([HODE, ...rader]) });
  const ny = async (reg, tidl) => { const id = (await send('/kostnader/ny', { reg })).to.split('/').pop(); await send('/kostnader/' + id, { leasing: '1000', km: '1000', forbruk: '1', dieselpris: '20' }); if (tidl) await send(`/kostnader/${id}/tidligere`, { former: tidl }); return id; };
  const a = await ny('EF 66661', 'EF 66660'), b = await ny('EF 66662'), K = '11112222333344440001', K2 = '11112222333344440002';
  const rad = async (id, mm) => { const t = (await hent(`/regnskap/${id}?aar=2032`)).text, i = t.indexOf(`name="diesel-${mm}"`); return { felt: /value="([^"]*)"/.exec(t.slice(i))[1], tekst: t.slice(i, t.indexOf('</tr>', i)).replace(/<[^>]*>/g, '|') }; };
  assert.match((await rad(a, '02')).tekst, /Beregnet\|+2 000 kr|Beregnet/); assert.equal((await rad(a, '02')).felt, '2000');
  await send('/regnskap/' + a, { aar: '2032', 'diesel-03': '700' });
  const f = (nr, reg, kort, m, netto, valuta = 'NOK') => [nr, '', reg, kort, dagNr(2032, m, 5), 'Sted', 'Diesel, Liter', 10, netto, netto * 1.25, valuta];
  const filer = [f('1', 'EF 66660', K, 2, 400), f('1', '', K, 2, 100), f('1', 'EF 66661', K, 3, 300), f('2', 'EF66662', K2, 2, 1000, 'SEK'), f('1', 'EF 99998', '5555666677778888', 2, 50), f('1', '', '9999888877776666', 2, 60)];
  let r = await last(filer); assert.deepEqual(JSON.parse(r.text), { ok: true, nye: 6, kjente: 0, andre: 0 }); assert.equal(JSON.parse((await last(filer)).text).nye, 0);
  assert.equal((await call('POST', base + '/fil', { cookie: admin, data: Buffer.from('x') })).status, 400);
  for (const [m, u] of [['GET', base], ['POST', base + '/godkjenn'], ['POST', base + '/fjern']]) assert.equal((await call(m, u, { cookie: bruker, ...(m === 'POST' ? { form: {} } : {}) })).status, 403); assert.equal((await last(filer, bruker)).status, 403);
  let s = (await hent(base)).text; assert.match(s, /EF 66661 <span class="muted">\(også EF66660\)<\/span><\/td><td>3<\/td><td>800 kr/); assert.match(s, /1 000,00 SEK/); assert.match(s, /Legg til de 700 kr som står der/); assert.match(s, /EF99998<br><span class="off">Ikke i Bilkostnader/); assert.match(s, /Kort 9999888877776666/);
  assert.equal((await rad(a, '02')).felt, '2000', 'ingenting endres før godkjenning');
  const valg = { ['bil-' + a]: 'legg', ['bil-' + b]: 'legg', 'ny-EF99998': 'nei', 'ny-9999888877776666': b, 'nok-2': '1 375' };
  for (const [k, v] of [['bil-' + a, ''], ['nok-2', ''], ['nok-2', '9999999'], ['ny-EF99998', '']]) assert.equal((await send(base + '/godkjenn', { ...valg, [k]: v })).status, 400, k); assert.equal((await rad(a, '02')).felt, '2000');
  r = await send(base + '/godkjenn', valg); assert.match(r.text, /5 fyllinger er lagt inn/); assert.match(r.text, /1 fylling ikke tatt med/);
  // 1 000 SEK på en faktura på 1 250 SEK som kostet 1 375 kr, blir 1 100 kr. Fyllinger erstatter det beregnede, men legges til det du har skrevet.
  let x = await rad(a, '02'); assert.equal(x.felt, ''); assert.match(x.tekst, /500 kr fra rapport/); x = await rad(a, '03'); assert.equal(x.felt, '700'); assert.match(x.tekst, /Endret.*300 kr fra rapport/); assert.match((await rad(b, '02')).tekst, /1 160 kr fra rapport/);
  assert.match((await hent(`/regnskap/${a}?aar=2032`)).text, /3 fyllinger fra rapporter i 2032/); await send('/regnskap/' + a, { aar: '2032', 'inn-02': '5000', 'diesel-02': '', 'inn-03': '5000', 'diesel-03': '700' });
  assert.match((await hent(`/regnskap/${a}?aar=2032`)).text, /Fortjeneste så langt i 2032: 6 500 kr/);
  assert.match((await send(base + '/godkjenn', valg)).text, /Ingen fyllinger venter/); await last(filer); assert.doesNotMatch((await hent(base)).text, /Venter på godkjenning/);
  // Angre, og bytt ut det som står. Ny angring henter det gamle tilbake.
  const angre = async () => send(base + '/angre', { id: (await hent(base)).text.match(/name="id" value="(\d+)"/)[1] });
  await angre(); assert.equal((await rad(a, '02')).felt, '2000'); assert.equal((await rad(a, '03')).felt, '700');
  await send(`/kostnader/${a}/maned`, { maned: '2032-02', km: '1000', diesel: '900', verksted: '0', bom: '0' });
  // Kortet uten bilnummer er husket fra forrige godkjenning.
  s = (await hent(base)).text; assert.doesNotMatch(s, /Kort 9999888877776666/); assert.match(s, /Bytt ut de 1 600 kr som står der/); assert.match(s, /name="nok-2"[^>]*value="1375"/);
  await send(base + '/godkjenn', { ...valg, ['bil-' + a]: 'bytt' }); const side = async () => (await hent(`/regnskap/${a}?aar=2032`)).text; assert.match(await side(), /500 kr \(ført\)/); assert.equal((await rad(a, '03')).felt, '');
  await angre(); assert.match(await side(), /900 kr \(ført\)/); assert.equal((await rad(a, '03')).felt, '700');
  assert.match((await send(base + '/fjern')).text, /6 fyllinger er fjernet/); for (const id of [a, b]) await send(`/kostnader/${id}/slett`);
});

test('drivstoff: veiavgift i rapporten erstatter de faste avgiftene i måneden', async () => {
  const admin = (await login(ADMIN, PW)).cookie, base = '/regnskap/drivstoff', send = (url, form = {}) => call('POST', url, { cookie: admin, form });
  const hent = async url => (await call('GET', url, { cookie: admin })).text.replace(/[\u00a0\u202f]/g, ' ');
  const id = (await send('/kostnader/ny', { reg: 'EF 66671' })).to.split('/').pop(); await send('/kostnader/' + id, { leasing: '1000', avgifter: '300', km: '1000', forbruk: '1', dieselpris: '20' });
  await send('/regnskap/' + id, { aar: '2032', 'inn-02': '5000', 'diesel-02': '700', 'inn-03': '5000', 'diesel-03': '700' });
  const linje = (vare, m, netto) => ['7', '', 'EF 66671', '11112222333344440009', dagNr(2032, m, 5), 'Sted', vare, 1, netto, netto, 'NOK'];
  const data = lagXlsx([HODE, linje('Veiavgift', 2, 450), linje('AD-BLUE PUMPE', 2, 100), linje('Veiavgift', 3, 80), linje('Vask', 2, 999)]);
  assert.deepEqual(JSON.parse((await call('POST', base + '/fil', { cookie: admin, data })).text), { ok: true, nye: 3, kjente: 0, andre: 1 });
  const s = await hent(base); assert.match(s, /100 kr<br>Veiavgift: 530 kr/); assert.match(s, /Bytt ut de 700 kr som står der/, 'bare drivstoff i måneder med fyllinger byttes ut');
  const r = await send(base + '/godkjenn', { ['bil-' + id]: 'bytt' }); assert.match(r.text, /3 linjer er lagt inn/); assert.match(r.text.replace(/[\u00a0\u202f]/g, ' '), /630 kr <span class="muted">\(veiavgift 530 kr\)/);
  // Februar: 1 000 + 450 + 100. Mars: 1 000 + 80 + 700 som du har skrevet selv.
  assert.match(await hent(`/regnskap/${id}?aar=2032`), /Fortjeneste så langt i 2032: 6 670 kr/);
  // En ført måned har avgiftene fra før, og får veiavgiften i tillegg: 1 300 + 50 + 100 + 450.
  await send(`/kostnader/${id}/maned`, { maned: '2032-02', km: '1000', diesel: '50', verksted: '0', bom: '0' });
  assert.match(await hent(`/regnskap/${id}?aar=2032`), /Fortjeneste så langt i 2032: 6 320 kr/);
  await send(base + '/angre', { id: (await hent(base)).match(/name="id" value="(\d+)"/)[1] }); await send(base + '/fjern'); await send(`/kostnader/${id}/slett`);
});

test('avregning: en fil som tar for lang tid, stopper ikke portalen', async () => {
  await assert.rejects(lesTrygt(lagAvregning({ turer: [['EF33333', 5]] }), 0), /for lang tid/);
  await assert.rejects(lesTrygt(Buffer.from('hei')), /ikke en PDF/); assert.equal((await lesTrygt(lagAvregning({ turer: [['EF33333', 5]] }))).total, 5);
});

test('opplastingen forteller hvor filene havnet', () => {
  assert.deepEqual(oppsummer([{ navn: 'a', mappe: 'Ola', ny: true }, { navn: 'b', mappe: 'Ola', ny: true }, { navn: 'c', mappe: 'Ola', ny: false }, { navn: 'd', feil: 'Ødelagt.' }]),
    ['Ola: 2 filer lagt inn', 'Ola: 1 fil lå der fra før', 'd: Ødelagt.']);
});

test('prisskjemaet på nettsiden sendes til post-adressen, og bare dit', async () => {
  const admin = (await login(ADMIN, PW)).cookie, base = '/regnskap/avregning', client = '11111111-2222-3333-4444-555555555555', tenant = '66666666-7777-8888-9999-000000000000';
  const ms = { scope: 'Mail.Read', sendt: [], status: 202 };
  falskPost = async (url, o = {}) => {
    const json = (d, status = 200) => new Response(JSON.stringify(d), { status });
    if (url.endsWith('/token')) { const f = Object.fromEntries(o.body); if (f.grant_type === 'refresh_token' && /Mail\.Send/.test(f.scope) && !/Mail\.Send/.test(ms.scope)) return json({ error: 'invalid_grant' }, 400); return json({ access_token: 'a1', refresh_token: 'r', scope: ms.scope }); }
    if (url.endsWith('/me/sendMail')) { assert.equal(o.method, 'POST'); assert.equal(o.headers.Authorization, 'Bearer a1'); ms.sendt.push(JSON.parse(o.body)); return new Response(null, { status: ms.status }); }
    return json({ value: url.includes('/mailFolders?') ? [{ id: 'M' }] : [] });
  };
  const felt = { type: 'Ekspress', fra: 'Ålgård', til: 'Bø & Omegn', gods: '4 paller\n1200 kg', navn: 'Kari', kontakt: 'kari@eksempel.no' };
  const spor = (x = {}, headers = {}) => call('POST', '/foresporsel', { form: { ...felt, ...x }, headers: { origin: 'https://aktransport.no', 'sec-fetch-site': 'same-site', ...headers } });
  const side = async () => (await call('GET', base, { cookie: admin })).text;
  const koble = async () => { const t = (await call('POST', `${base}/epost/koble`, { cookie: admin, form: { client, tenant } })).text, state = new URL(t.match(/href="(https:\/\/login\.microsoftonline\.com\/[^"]+)"/)[1].replaceAll('&amp;', '&')).searchParams.get('state'); assert.equal((await call('GET', `${base}/epost/svar?${new URLSearchParams({ code: 'k', state })}`, { cookie: admin })).status, 303); };
  // Uten tilgang til å sende får kunden vite at det ikke gikk, og hentingen er fortsatt koblet til.
  assert.equal((await spor()).status, 503); await koble(); assert.match(await side(), /Gi tilgang til å sende/); assert.equal((await spor()).status, 503); assert.equal(ms.sendt.length, 0); assert.match(await side(), /Koblet til\./);
  ms.scope = 'Mail.Read Mail.Send'; await koble(); assert.match(await side(), /sendes til post-adressen din/);
  let r = await spor(); assert.equal(r.status, 200); assert.equal(r.headers['access-control-allow-origin'], 'https://aktransport.no');
  const { message: m } = ms.sendt[0]; assert.deepEqual(m.toRecipients, [{ emailAddress: { address: 'post@' + ADMIN.split('@')[1] } }]); assert.deepEqual(m.replyTo, [{ emailAddress: { address: felt.kontakt } }]); assert.equal(m.subject, 'Prisforespørsel fra nettsiden: Ålgård – Bø & Omegn'); assert.equal(m.body.contentType, 'Text');
  for (const x of ['Gjelder: Ekspress', 'Gods: 4 paller\n1200 kg', 'Navn: Kari']) assert.ok(m.body.content.includes(x));
  assert.equal((await spor({ kontakt: '+47 900 00 000', fra: 'A\r\nBcc: ond@ond.no' }, { origin: 'http://www.aktransport.no' })).status, 200); assert.equal(ms.sendt[1].message.replyTo, undefined); assert.ok(!/[\r\n]/.test(ms.sendt[1].message.subject));
  for (const origin of [undefined, 'https://ond.no', 'https://aktransport.no.ond.no', 'https://xaktransport.no', 'null']) assert.equal((await spor({}, { origin })).status, 403);
  for (const x of [{ fra: ' ' }, { gods: '' }, { navn: '' }, { kontakt: 'ring meg' }]) assert.equal((await spor(x)).status, 400);
  assert.equal((await spor({ nettside: 'x' })).status, 200); assert.equal(ms.sendt.length, 2, 'roboter får svar, men ingenting sendes'); assert.equal((await call('GET', '/foresporsel')).to, '/logg-inn');
  ms.status = 500; assert.equal((await spor()).status, 503); ms.status = 202;
  for (let i = 0; i < 5; i++) assert.equal((await spor({}, { 'x-real-ip': 'samme' })).status, 200); assert.equal((await spor({}, { 'x-real-ip': 'samme' })).status, 429);
  await call('POST', `${base}/epost/fra`, { cookie: admin, form: {} }); assert.equal((await spor()).status, 503);
});

test('skjemaer fra andre nettsteder avvises', async () => {
  const admin = (await login(ADMIN, PW)).cookie, form = { navn: 'Hack', epost: 'hack@eksempel.no' };
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': undefined }, { 'sec-fetch-site': undefined, origin: 'https://ond.no' }])
    assert.equal((await call('POST', '/brukere/ny', { cookie: admin, form, headers })).status, 403);
  assert.doesNotMatch((await call('GET', '/brukere', { cookie: admin })).text, /hack@/);
  assert.equal((await call('POST', '/logg-ut', { cookie: admin, headers: { 'sec-fetch-site': undefined, origin: 'http://127.0.0.1:' + port } })).status, 303);
});

test('navn med HTML vises som tekst, og store skjemaer avvises', async () => {
  const admin = (await login(ADMIN, PW)).cookie;
  await newUser(admin, '<script>alert(1)</script>', 'html@eksempel.no');
  const t = (await call('GET', '/brukere', { cookie: admin })).text;
  assert.ok(!t.includes('<script>')); assert.ok(t.includes('&lt;script&gt;'));
  assert.equal((await login('a@b.no', 'x'.repeat(20_000))).status, 413);
});

test('utlogging, inaktivitet og sju døgn avslutter økten', async () => {
  const inne = async c => (await call('GET', '/', { cookie: c })).status === 200;
  const a = (await login(ADMIN, PW)).cookie;
  await call('POST', '/logg-ut', { cookie: a }); assert.equal(await inne(a), false);
  const b = (await login(ADMIN, PW)).cookie;
  clock += 7 * 3_600_000; assert.equal(await inne(b), true);
  clock += 7 * 3_600_000; assert.equal(await inne(b), true);
  clock += 9 * 3_600_000; assert.equal(await inne(b), false);
  const c = (await login(ADMIN, PW)).cookie;
  for (let i = 0; i < 24; i++) { clock += 7 * 3_600_000; assert.equal(await inne(c), true); }
  clock += 3_600_000; assert.equal(await inne(c), false);
});

test('brukere og økter overlever omstart, og førstegangssiden åpnes ikke igjen', async () => {
  const c = (await login(ADMIN, PW)).cookie;
  await stop(); await start();
  assert.equal(server.setupCode, '');
  assert.equal((await call('GET', '/oppstart')).to, '/logg-inn');
  assert.equal((await call('GET', '/', { cookie: c })).status, 200);
  assert.equal((await login(ADMIN, PW)).status, 303);
});

test('passord ligger ikke i klartekst i databasen', () => {
  const raw = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'latin1')).join('');
  assert.ok(raw.includes(ADMIN)); assert.ok(!raw.includes(PW)); assert.ok(!raw.includes('nytt-passord-123'));
});
