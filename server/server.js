'use strict';
// Innlogging foran DDD-analysen. Bruker bare det som følger med Node.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { createRoute } = require('./rute.js');
const { createTolls } = require('./bom.js');
const { FILTYPER } = require('./timelister.js');
const { DDDTYPER } = require('./dddmapper.js');
const kost = require('./kostnad.js');
const { lesTrygt, del } = require('./avregning.js');
const { lesFyllinger } = require('./drivstoff.js');
const { createMail } = require('./epost.js');
require('../kilde/js/ddd.js'); require('../kilde/js/mapper.js'); // samme leser som i nettleseren
const { DDD, Mapper } = globalThis;

const scrypt = promisify(crypto.scrypt);
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const IDLE = 8 * HOUR;             // logges ut etter 8 timer uten aktivitet
const MAX_AGE = 7 * 24 * HOUR;     // og uansett etter 7 døgn
const LOCK = 15 * MINUTE;
const MAX_PER_EMAIL = 5, MAX_PER_IP = 30;
const MIN_PASSWORD = 12, MAX_PASSWORD = 200;
const COOKIE = '__Host-sesjon', CONNECT_COOKIE = '__Host-koble', CONNECT = /^\/ddd\/koble\/([0-9a-f]{64})$/;
const HMS = 'HMS'; // mappen alle innloggede kan lese, i samme tabell som timelistene
const MAX_FILE = 5_000_000, MAX_FILES_TOTAL = 100_000_000; // timelister og DDD-filer ligger i databasen, med hver sin grense

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const normEmail = s => String(s || '').trim().toLowerCase();
const validEmail = s => s.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + (await scrypt(password.normalize('NFKC'), salt, 32, COST)).toString('hex');
}
async function checkPassword(password, stored) {
  const [salt, key] = stored.split(':');
  const got = await scrypt(password.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, COST);
  return crypto.timingSafeEqual(got, Buffer.from(key, 'hex'));
}
const passwordError = p =>
  p.length < MIN_PASSWORD ? `Passordet må ha minst ${MIN_PASSWORD} tegn.` :
  p.length > MAX_PASSWORD ? `Passordet kan ha høyst ${MAX_PASSWORD} tegn.` : '';

// Teller feil forsøk per nøkkel i et tidsvindu.
function limiter(max, now) {
  const seen = new Map();
  const live = k => { const e = seen.get(k); if (e && e.until <= now()) { seen.delete(k); return; } return e; };
  return {
    blocked: k => (live(k)?.n || 0) >= max,
    hit(k) {
      if (seen.size > 5000) for (const key of [...seen.keys()]) live(key);
      const e = live(k) || { n: 0 };
      e.n++; e.until = now() + LOCK; seen.set(k, e);
    },
    clear: k => seen.delete(k)
  };
}

const CSS = `
*{box-sizing:border-box}body{margin:0;min-height:100vh;font:16px/1.5 system-ui,"Segoe UI",sans-serif;color:#16171b;background:#f1f2f4}
h1{font-size:24px;margin:0}h2{font-size:18px;margin:0 0 4px}p{margin:0}a{color:#b8281e}
:focus-visible{outline:3px solid #338ced;outline-offset:2px}
.center{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px 16px}
.card{width:100%;max-width:380px;background:#fff;border:1px solid #e3e4e7;border-radius:10px;padding:32px 28px}
.muted{color:#5a6470}label{display:block;font-size:14px;margin:14px 0 4px}
input,select{font:inherit;width:100%;height:44px;padding:0 12px;border:1px solid #8a939e;border-radius:6px;background:#fff;color:#16171b}
button{font:inherit;cursor:pointer;border:1px solid #8a939e;background:#fff;color:#16171b;border-radius:6px;padding:5px 12px;font-size:14px}
a.go{display:block;margin-top:14px;padding:11px 16px;border-radius:6px;background:#cf2e24;color:#fff;font-weight:600;text-align:center;text-decoration:none}a.go:hover{background:#b8281e}
button.go{width:100%;height:46px;margin-top:20px;border:0;background:#cf2e24;color:#fff;font-weight:600;font-size:16px}
.hint{font-size:14px;margin-top:18px}.err,.ok{font-size:14px;margin-top:14px;padding:10px 12px;border-radius:6px}
.err{background:#fdecea;color:#8c1d18}.ok{background:#e6f4ea;color:#17512b}
.top{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;background:#fff;border-top:6px solid #16171b;border-bottom:3px solid #e5372c;padding:10px 20px}.top a:not(.home){color:#16171b;text-decoration:none;font-weight:600;font-size:15px}.top a:not(.home):hover{color:#b8281e;text-decoration:underline}
.top .home{margin-right:auto;display:block}.top form{margin:0}.logo{display:block}.center .logo{margin:0 auto 20px}.center .logo+h1{font-size:20px;text-align:center}
.page{max-width:960px;margin:0 auto;padding:28px 20px;display:grid;gap:20px}.page .card{max-width:none;padding:22px}
.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0 14px;align-items:end}
.wrap{overflow-x:auto;background:#fff;border:1px solid #e3e4e7;border-radius:10px}table{width:100%;border-collapse:collapse;min-width:720px}
th,td{text-align:left;padding:11px 14px;border-bottom:1px solid #ecedef;font-size:15px}th{font-size:13px;color:#5a6470}tr:last-child td{border:0}
.smal{min-width:0}.smal table{min-width:460px}.smal th,.smal td{padding:9px 8px}.smal td input{min-width:100px}.smal small{font-size:12px;color:#5a6470}
td form{display:inline-block;margin:2px 4px 2px 0}.off{color:#b3261e;font-weight:600}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px}
.tile{display:block;min-height:190px;color:inherit;text-decoration:none}.tile svg{width:44px;height:44px;display:block;margin-bottom:10px}
a.tile:hover{border-color:#cf2e24}
.tabs{display:flex;gap:8px}.tabs a{padding:8px 18px;border:1px solid #8a939e;border-radius:6px;background:#fff;color:#16171b;text-decoration:none}.tabs a[aria-current]{background:#cf2e24;border-color:#cf2e24;color:#fff;font-weight:600}
.check{display:flex;gap:8px;align-items:center}.check input{width:20px;height:20px}ul{margin:8px 0 0;padding-left:20px;font-size:14px}
details{margin:14px 0 6px;padding:12px 14px;border:1px solid #e3e4e7;border-radius:8px}summary{cursor:pointer;font-weight:600}#bommer ul,#bommer ol{list-style:none;padding:0;margin:6px 0 0}
#bomtreff button{display:flex;justify-content:space-between;gap:12px;width:100%;text-align:left;margin-top:4px;padding:8px 12px}#bomtreff small{display:block}#bomtreff span+span{white-space:nowrap}
#bomvalgt li{padding:12px 0;border-bottom:1px solid #ecedef;font-size:15px}.bomnavn{display:flex;justify-content:space-between;gap:12px;align-items:start;font-weight:600}#bomvalgt strong{display:block;margin-top:8px}#bomvalgt p{font-size:14px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:20px;align-items:start}
dl{display:grid;grid-template-columns:1fr auto;margin:8px 0 0}dt,dd{margin:0;padding:8px 0;border-bottom:1px solid #ecedef}dd{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.big{font-weight:600;font-size:20px;padding:14px 0}
.files{list-style:none;padding:0;font-size:15px}.files li{display:flex;flex-wrap:wrap;gap:4px 14px;align-items:center;padding:8px 0;border-top:1px solid #ecedef}.files a{margin-right:auto;overflow-wrap:anywhere}.drop{margin-top:12px}
.card.over{outline:3px dashed #cf2e24}.open{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin-top:12px}.open a.go{margin:0}.group{display:grid;gap:12px}.group h2{margin:0}
code{font:600 18px/1.4 ui-monospace,Consolas,monospace;user-select:all}`;

const html = (title, body) => `<!DOCTYPE html>
<html lang="nb"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} – AK Transport</title><link rel="stylesheet" href="/stil.css"></head><body>${body}</body></html>`;
// Logoen fra aktransport.no, tegnet som vektor.
const logo = (h, style = '') => `<svg class="logo" viewBox="146 200 656 416" height="${h}" role="img" aria-label="AK Transport"${style}><path fill="#e5372c" d="M318 206h70l25 140h-67l-6-52-57 120h143l19 104h-77l-7-58h-99l-28 58h-81zM538 206h73l-23 140h-74zM502 414h74l-19 104h-73zM700 206h95L665 347l72 171h-84l-38-101 57-36-69-59z"/><text x="146" y="612" textLength="604" font-family="Roboto,Arial,Helvetica,sans-serif" font-size="78" font-weight="700" font-style="italic" fill="#16171b">TRANSPORT</text></svg>`;
const note = (cls, text) => text ? `<p class="${cls}" role="${cls === 'err' ? 'alert' : 'status'}">${esc(text)}</p>` : '';
const topBar = u => `<nav class="top">${u.must_change ? `<span class="home">${logo(38)}</span>` : `<a class="home" href="/">${logo(38)}</a>`}${u.must_change ? '' : '<a href="/">Startside</a>'}${
  u.role === 'admin' && !u.must_change ? '<a href="/brukere">Brukere</a>' : ''}<a href="/konto">Min konto</a><form method="post" action="/logg-ut"><button>Logg ut</button></form></nav>`;

const loginPage = (email = '', error = '') => html('Logg inn', `<main class="center"><form class="card" method="post" action="/logg-inn">
${logo(84)}<h1>Logg inn på portalen</h1>${note('err', error)}
<label for="epost">E-post</label><input id="epost" name="epost" type="email" autocomplete="username" required maxlength="200" value="${esc(email)}"${email ? '' : ' autofocus'}>
<label for="passord">Passord</label><input id="passord" name="passord" type="password" autocomplete="current-password" required maxlength="${MAX_PASSWORD}"${email ? ' autofocus' : ''}>
<button class="go">Logg inn</button><p class="hint muted">Glemt passord? Kontakt administrator.</p></form></main>`);

const homePage = u => { const admin = u.role === 'admin'; return html('Startside', `${topBar(u)}<main class="page"><h1>Hva vil du gjøre?</h1><div class="tiles">
<a class="card tile" href="${admin ? '/ddd/mapper' : '/ddd'}"><svg viewBox="0 0 44 44" aria-hidden="true"><path d="M2 38h40" stroke="#8a939e" stroke-width="2"/><path d="M4 30h6v8H4zM30 24h4v14h-4z" fill="#8a939e"/><path d="M12 8h8v30h-8zM22 8h6v30h-6zM36 14h5v24h-5z" fill="#e5372c"/></svg><h2>DDD-filer</h2><p class="muted">${admin ? 'Mapper for førere og biler. Sjekk kjøre- og hviletid.' : 'Sjekk kjøre- og hviletid fra førerkort og fartsskriver.'}</p></a>
<a class="card tile" href="/prising"><svg viewBox="0 0 44 44" aria-hidden="true"><rect x="7" y="3" width="30" height="38" rx="4" fill="none" stroke="#e5372c" stroke-width="3"/><path d="M13 10h18v7H13z" fill="#e5372c"/><path d="M13 23h4v4h-4zM20 23h4v4h-4zM27 23h4v4h-4zM13 31h4v4h-4zM20 31h4v4h-4zM27 31h4v4h-4z" fill="#8a939e"/></svg><h2>Prising</h2><p class="muted">Regn ut pris for lastebil eller varebil.</p></a>
<a class="card tile" href="/hms"><svg viewBox="0 0 44 44" aria-hidden="true"><path d="M22 3l16 6v12c0 10-7 17-16 20C13 38 6 31 6 21V9z" fill="none" stroke="#8a939e" stroke-width="3" stroke-linejoin="round"/><path d="M19 12h6v7h7v6h-7v7h-6v-7h-7v-6h7z" fill="#e5372c"/></svg><h2>HMS</h2><p class="muted">HMS-plan, risikoanalyser og skjemaer.</p></a>
${admin ? `<a class="card tile" href="/timelister"><svg viewBox="0 0 44 44" aria-hidden="true"><path d="M3 9h14l4 5h20v23H3z" fill="none" stroke="#8a939e" stroke-width="3" stroke-linejoin="round"/><circle cx="22" cy="25" r="8" fill="#e5372c"/><path d="M22 20v5l4 2" fill="none" stroke="#fff" stroke-width="2"/></svg><h2>Timelister</h2><p class="muted">Mapper med timelister. Bare administrator ser dem.</p></a>
<a class="card tile" href="/kostnader"><svg viewBox="0 0 44 44" aria-hidden="true"><path d="M2 11h24v20H2zM26 18h9l7 7v6H26z" fill="none" stroke="#8a939e" stroke-width="3" stroke-linejoin="round"/><circle cx="11" cy="33" r="5" fill="#e5372c"/><circle cx="33" cy="33" r="5" fill="#e5372c"/></svg><h2>Bilkostnader</h2><p class="muted">Se hva hver lastebil koster per måned og per km.</p></a>
<a class="card tile" href="/regnskap"><svg viewBox="0 0 44 44" aria-hidden="true"><path d="M3 9h14l4 5h20v23H3z" fill="none" stroke="#8a939e" stroke-width="3" stroke-linejoin="round"/><path d="M12 24h5v8h-5zM20 20h5v12h-5zM28 26h5v6h-5z" fill="#e5372c"/></svg><h2>Bilregnskap</h2><p class="muted">En mappe per lastebil. Skriv innkjørt og drivstoff, og se fortjenesten.</p></a>` : ''}
</div></main>`); };

const RATES = {
  dogn: ['Sjåfør, kr per døgn', 100_000], km: ['Bil, kr per km', 1000], farlig: ['Farlig gods, kr per avsender', 100_000], fortjeneste: ['Fortjeneste, % av prisen', 90],
  vmin: ['Minstepris, kr', 100_000], vtimer: ['Timer i minsteprisen', 24], vtime: ['Kr per ekstra time', 10_000], vkm: ['Kr per km', 1000]
};
const PRICING = { lastebil: ['dogn', 'km', 'farlig', 'fortjeneste'], varebil: ['vmin', 'vtimer', 'vtime', 'vkm'] };
const priceUrl = type => type === 'varebil' ? '/prising/varebil' : '/prising';
const nok = n => n.toLocaleString('nb-NO', { maximumFractionDigits: 2 });
const field = (id, label, value, step = 'any') => `<label for="${id}">${label}</label><input id="${id}" type="number" min="0" step="${step}" value="${value}">`;
const line = (label, key, cls = '') => `<dt${cls}>${label}</dt><dd${cls} data-ut="${key}"></dd>`;
const totals = line('Pris eks. mva.', 'pris', ' class="big"') + line('Mva. 25 %', 'mva') + line('Pris inkl. mva.', 'medMva');
const ROUTE_FIELDS = `<div id="rute"><label for="fra">Fra</label><input id="fra" type="text" maxlength="100" value="Sandnes">
<label for="til">Bestemmelsessted</label><input id="til" type="text" maxlength="100" value="Mongstad">
<label class="check"><input id="retur" type="checkbox" checked> Tur/retur</label>
<label for="avreise">Avreise</label><input id="avreise" type="datetime-local">
<label for="lengde">Bilens lengde</label><select id="lengde"><option value="kort">Under 6 meter</option><option value="lang">6–8 meter</option></select>
<label for="drivstoff">Drivstoff</label><select id="drivstoff"><option value="diesel">Diesel</option><option value="bensin">Bensin</option><option value="el">Elbil</option></select>
<button type="button" id="hent" class="go">Hent bom og ferge</button><p class="hint" id="rutestatus" role="status"></p><ul id="punkter"></ul></div>`;
const TOLL_FIELDS = `<details id="bommer"><summary>Velg bommer fra liste (valgfritt)</summary>
<label for="bomsok">Søk etter bom</label><input id="bomsok" type="search" maxlength="100" placeholder="Sted, vei eller navn" disabled>
<ul id="bomtreff"></ul><ol id="bomvalgt"></ol>
<label class="check"><input id="autopass" type="checkbox" checked> AutoPASS-avtale (20 % rabatt)</label>
${field('bomferge', 'Ferge, kr (med bompenger som betales på fergen)', 0)}
<p class="hint" id="bomstatus" role="status"></p>
<p class="hint muted">Legg til bommene i den rekkefølgen du kjører. Prisene gjelder bil under 3,5 tonn, ikke elbil. Timesregelen regnes som om du passerer bommene i samme område innen en time. Kilde: Statens vegvesen (NVDB). Kontroller summen på store oppdrag.</p></details>`;
const routeLink = type => `<section class="card"><h2>Finn ruten først</h2><p class="muted">Skriv inn fra og til, og se alle bommer, ferger og antatt kjøretid.</p>
<a class="go" href="https://bompengekalkulator.no/" target="_blank" rel="noopener noreferrer">Se bommer, ferger og kjøretid</a>
<p class="hint muted">Åpner bompengekalkulator.no i ny fane. ${type === 'varebil'
    ? 'Velg Bil, drivstoff og Retur. Skriv kjøretid, kilometer og summen av bom og ferje inn i feltene under.'
    : 'Velg Lastebil og Retur. Skriv kilometer og summen av bom og ferje inn i feltene under.'}</p></section>`;
const PRICE_VIEW = {
  lastebil: r => ({
    fields: field('dogn', 'Antall døgn', 1, 0.5) + field('km', 'Kilometer', 0) + field('bom', 'Bom og ferge, kr', 0) + field('avsendere', 'Farlig gods, antall avsendere', 0, 1),
    lines: line(`Sjåfør (${nok(r.dogn)} kr per døgn)`, 'sjafor') + line(`Bil (${nok(r.km)} kr per km)`, 'bil') + line('Bom og ferge', 'bom')
      + line(`Farlig gods (${nok(r.farlig)} kr per avsender)`, 'farlig') + line(`Fortjeneste (${nok(r.fortjeneste)} %)`, 'fortjeneste') + totals
  }),
  varebil: (r, auto) => ({
    fields: '<p class="muted">Utfylt med Sandnes–Mongstad tur/retur som eksempel. Skriv inn din egen tur.</p>' + (auto ? ROUTE_FIELDS : '')
      + field('timer', 'Kjøretid totalt, timer', 11.5, 0.5) + field('venting', 'Lasting, lossing og venting, timer', 0.5, 0.5) + field('km', 'Kilometer totalt', 572) + field('bom', 'Bom og ferge, kr', 903) + TOLL_FIELDS
      + field('tillegg', 'Andre tillegg, kr (overtid, overnatting)', 0),
    lines: line(`Minstepris (${nok(r.vtimer)} timer)`, 'minste') + line(`Timer utover ${nok(r.vtimer)} (${nok(r.vtime)} kr per time)`, 'ekstra') + line(`Bil (${nok(r.vkm)} kr per km)`, 'bil')
      + line('Bom og ferge', 'bom') + line('Andre tillegg', 'tillegg') + totals + line('Eks. mva. per km', 'perKm')
  })
};
const pricePage = (u, r, type, auto, error = '', ok = '') => {
  const v = PRICE_VIEW[type](r, auto);
  const tab = (t, label) => `<a href="${priceUrl(t)}"${t === type ? ' aria-current="page"' : ''}>${label}</a>`;
  return html(type === 'varebil' ? 'Prising varebil' : 'Prising lastebil', `${topBar(u)}<main class="page"><h1>Prising</h1>
<nav class="tabs" aria-label="Velg bil">${tab('lastebil', 'Lastebil')}${tab('varebil', 'Varebil')}</nav>${note('err', error)}${note('ok', ok)}
${routeLink(type)}<div class="cols"><form class="card" id="tur" data-type="${type}" ${PRICING[type].map(k => `data-${k}="${r[k]}"`).join(' ')} autocomplete="off"><h2>Oppdraget</h2>${v.fields}</form>
<section class="card" aria-live="polite" aria-atomic="true"><h2>Pris</h2><dl>${v.lines}</dl></section></div>
${u.role === 'admin' ? `<form class="card" method="post" action="${priceUrl(type)}" autocomplete="off"><h2>Satser for ${type}</h2><p class="muted">Gjelder for alle som bruker prisingen. Bare administrator kan endre dem.</p><div class="row">${
  PRICING[type].map(k => `<div><label for="s-${k}">${RATES[k][0]}</label><input id="s-${k}" name="${k}" type="number" min="0" max="${RATES[k][1]}" step="0.01" required value="${r[k]}"></div>`).join('')
}</div><button class="go">Lagre satser</button></form>` : ''}</main><script src="/pris.js"></script>`);
};

const accountPage =(u, error = '', ok = '') => html('Min konto', `${topBar(u)}<main class="page"><form class="card" method="post" action="/konto">
<h1>${u.must_change ? 'Velg ditt eget passord' : 'Min konto'}</h1><p class="muted">${esc(u.name)}, ${esc(u.email)}</p>
${u.must_change ? '<p class="hint">Du er logget inn med et midlertidig passord. Velg et nytt før du går videre.</p>' : ''}${note('err', error)}${note('ok', ok)}
<label for="n">Passordet du har nå</label><input id="n" name="naa" type="password" autocomplete="current-password" required maxlength="${MAX_PASSWORD}">
<label for="ny">Nytt passord (minst ${MIN_PASSWORD} tegn)</label><input id="ny" name="ny" type="password" autocomplete="new-password" required minlength="${MIN_PASSWORD}" maxlength="${MAX_PASSWORD}">
<label for="ny2">Gjenta nytt passord</label><input id="ny2" name="ny2" type="password" autocomplete="new-password" required maxlength="${MAX_PASSWORD}">
<button class="go">Lagre nytt passord</button></form></main>`);

const time = new Intl.DateTimeFormat('nb-NO', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Oslo' });
function usersPage(me, users, { error = '', ok = '', temp = null, name = '', email = '' } = {}) {
  const act = (u, what, label) => `<form method="post" action="/brukere/${what}"><input type="hidden" name="id" value="${u.id}"><button aria-label="${esc(label + ': ' + u.name)}">${label}</button></form>`;
  const rows = users.map(u => `<tr><td>${esc(u.name)}<br><span class="muted">${esc(u.email)}</span></td><td>${u.role === 'admin' ? 'Administrator' : 'Bruker'}</td>
<td>${u.last_login ? esc(time.format(u.last_login)) : 'Aldri'}</td><td${u.blocked ? ' class="off">Sperret' : '>Aktiv'}</td><td>${u.id === me.id ? '<span class="muted">Deg</span>' :
    act(u, 'sperr', u.blocked ? 'Åpne' : 'Sperr') + act(u, 'passord', 'Nytt passord') + act(u, 'rolle', u.role === 'admin' ? 'Gjør til bruker' : 'Gjør til administrator')}</td></tr>`).join('');
  return html('Brukere', `${topBar(me)}<main class="page"><h1>Brukere</h1>${note('err', error)}${note('ok', ok)}
${temp ? `<div class="card" role="status"><h2>Midlertidig passord for ${esc(temp.name)}</h2><p><code>${esc(temp.password)}</code></p><p class="hint">Vises bare nå. Gi det til personen, som må velge sitt eget passord ved første innlogging.</p></div>` : ''}
<div class="wrap"><table><thead><tr><th>Navn</th><th>Rolle</th><th>Sist innlogget</th><th>Tilgang</th><th>Endre</th></tr></thead><tbody>${rows}</tbody></table></div>
<form class="card" method="post" action="/brukere/ny" autocomplete="off"><h2>Ny bruker</h2><div class="row">
<div><label for="navn">Navn</label><input id="navn" name="navn" required maxlength="100" value="${esc(name)}"></div>
<div><label for="e">E-post</label><input id="e" name="epost" type="email" required maxlength="200" value="${esc(email)}"></div>
<div><label for="r">Rolle</label><select id="r" name="rolle"><option value="user">Bruker</option><option value="admin">Administrator</option></select></div>
</div><button class="go">Opprett bruker</button></form></main>`);
}

const count = n => `${n} ${n === 1 ? 'fil' : 'filer'}`;
const dropForm = action => (name, value, label, aria, ask) => `<form method="post" action="${action}" data-sporsmal="${esc(ask)}"><input type="hidden" name="${name}" value="${esc(value)}"><button disabled aria-label="${esc(aria)}">${label}</button></form>`;
function hmsPage(me, files, { error = '', ok = '' } = {}) {
  const admin = me.role === 'admin', drop = dropForm('/hms/slett');
  return html('HMS', `${topBar(me)}<main class="page"><h1>HMS</h1>${note('err', error)}${note('ok', ok)}
<section class="card"><h2>Dokumenter</h2>${files.length ? `<ul class="files">${files.map(f => `<li data-fil="${esc(HMS + '/' + f.name)}"><a href="/hms/fil/${f.id}">${esc(f.name)}</a><span class="muted">${esc(time.format(f.saved))}</span>${
    admin ? drop('id', f.id, 'Slett', 'Slett ' + f.name, `Slette «${f.name}» fra portalen? Det kan ikke angres.`) : ''}</li>`).join('')}</ul><p class="hint muted">Trykk på et dokument for å laste det ned.</p>` : '<p class="muted">Ingen dokumenter er lagt inn ennå.</p>'}</section>
${admin ? `<section class="card"><h2>Legg inn dokumenter</h2><p class="muted">Alle som kan logge inn i portalen, kan lese dokumentene. Ikke legg inn helseopplysninger eller andre private opplysninger her.</p>
<input id="mappe" type="file" multiple hidden accept=".pdf,.docx,.xlsx" data-mappe="${HMS}" data-til="/hms/fil"><button type="button" id="lastopp" class="go" disabled>Velg filer</button><p class="hint" id="status" role="status"></p>
<p class="hint muted">En fil med samme navn erstatter den gamle.</p></section>` : ''}</main>${admin ? '<script src="/timelister.js"></script>' : ''}`);
}
function timesheetPage(me, files, { error = '', ok = '' } = {}) {
  const folders = Map.groupBy(files, f => f.folder), drop = dropForm('/timelister/slett');
  const list = [...folders].map(([folder, items]) => `<details class="card"><summary>${esc(folder)} (${count(items.length)})</summary><ul class="files">${
    items.map(f => `<li data-fil="${esc(folder + '/' + f.name)}"><a href="/timelister/fil/${f.id}">${esc(f.name)}</a><span class="muted">${esc(time.format(f.saved))}</span>${
      drop('id', f.id, 'Slett', 'Slett ' + f.name, `Slette «${f.name}» fra portalen? Det kan ikke angres.`)}</li>`).join('')
  }</ul><div class="drop">${drop('mappe', folder, 'Slett hele mappen', 'Slett hele mappen ' + folder, `Slette mappen «${folder}» med ${count(items.length)} fra portalen? Det kan ikke angres.`)}</div></details>`).join('');
  return html('Timelister', `${topBar(me)}<main class="page"><h1>Timelister</h1>${note('err', error)}${note('ok', ok)}
<section class="card"><h2>Last opp en mappe</h2><p class="muted">Velg én mappe om gangen. Bare administrator ser timelistene.</p>
<input id="mappe" type="file" webkitdirectory multiple hidden><button type="button" id="lastopp" class="go" disabled>Velg mappe</button><p class="hint" id="status" role="status"></p>
<p class="hint muted">Trykk på en fil for å laste den ned. Endrer du den i Excel, laster du opp mappen på nytt. Da erstattes filer med samme navn.</p></section>
${list || '<p class="muted">Ingen timelister er lastet opp ennå.</p>'}</main><script src="/timelister.js"></script>`);
}

// PC-er som er godkjent, sender filer med sin egen nøkkel. Portalen lagrer bare et avtrykk av den.
const connectPage = (me, hash) => html('Koble til PC', `${topBar(me)}<main class="page"><form class="card" method="post" action="/ddd/koble/${hash}"><h1>Koble PC-en til portalen?</h1>
<p>Kontroller at det står samme kode i vinduet «Sorter DDD-filer»:</p><p><code>${hash.slice(0, 3)} ${hash.slice(3, 6)}</code></p>
<p class="hint muted">PC-en kan bare legge inn DDD-filer. Den kan ikke se, hente eller slette noe. Godkjenn bare hvis du selv nettopp trykket på Koble til portalen.</p><button class="go">Godkjenn PC-en</button></form></main>`);

function dddPage(me, files, devices, { error = '', ok = '' } = {}) {

  const drop = dropForm('/ddd/slett');
  const group = (kind, title, hint) => {
    const folders = [...Map.groupBy(files.filter(f => f.kind === kind), f => f.folder)];
    return folders.length ? `<div class="group"><h2>${title}</h2><p class="muted">${hint}</p>${folders.map(([folder, items]) => `<details class="card"><summary>${esc(folder)} (${count(items.length)})</summary>
<div class="open"><a class="go" href="/ddd/sjekk/${items[0].id}">Sjekk kjøre- og hviletid</a></div><ul class="files">${
      items.map(f => `<li><a href="/ddd/fil/${f.id}">${esc(f.name)}</a><span class="muted">Lagt inn ${esc(time.format(f.saved))}</span>${drop('id', f.id, 'Slett', 'Slett ' + f.name, `Slette «${f.name}» fra portalen? Det kan ikke angres.`)}</li>`).join('')
    }</ul><div class="drop">${drop('mappe', folder, 'Slett hele mappen', 'Slett hele mappen ' + folder, `Slette mappen «${folder}» med ${count(items.length)} fra portalen? Det kan ikke angres.`)}</div></details>`).join('')}</div>` : '';
  };
  return html('DDD-filer', `${topBar(me)}<main class="page"><h1>DDD-filer</h1>${note('err', error)}${note('ok', ok)}
<section class="card" id="felt"><h2>Legg inn nye filer</h2><p class="muted">Slipp filene her, eller trykk Velg filer. Portalen finner riktig fører eller bil selv.</p>
<input id="filer" type="file" multiple accept=".ddd,.tgd,.c1b,.v1b,.esm,.DDD,.TGD,.C1B,.V1B,.ESM" hidden><button type="button" id="lastopp" class="go" disabled>Velg filer</button><div class="hint" id="status" role="status"></div>
<p class="hint muted">Filene lagres i portalen, og bare administrator ser dem. <a href="/ddd">Sjekk en fil uten å lagre den</a></p></section>
<div id="liste" class="page">${files.length ? group('card', 'Førere', 'Trykk på en fører for å sjekke kjøre- og hviletiden.') + group('vu', 'Biler', 'Bilfiler viser bare det som er kjørt i den bilen. Bruk førermappen for å sjekke en fører.') : '<p class="muted">Ingen DDD-filer er lagt inn ennå.</p>'}</div>
${devices.length ? `<section class="card"><h2>PC-er som sender filer selv</h2><ul class="files">${devices.map(d => `<li><span>Koblet til ${esc(time.format(d.created))}</span><span class="muted">Sist brukt ${d.used ? esc(time.format(d.used)) : 'aldri'}</span>${dropForm('/ddd/koble-fra')('id', d.id, 'Koble fra', 'Koble fra PC', 'Koble fra PC-en? Den kan ikke sende flere filer før du godkjenner den på nytt.')}</li>`).join('')}</ul></section>` : ''}</main>
<script src="/dddmapper.js"></script>`);
}

// ---- Bilkostnader ----
const kr = n => nok(Math.round(n)) + ' kr', krKm = n => n === null ? '–' : n.toLocaleString('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr';
const monthName = m => { const s = new Intl.DateTimeFormat('nb-NO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(m + '-01T00:00:00Z')); return s[0].toUpperCase() + s.slice(1); };
const numField = (id, name, label, value) => `<div><label for="${id}">${label}</label><input id="${id}" name="${name}" type="text" inputmode="decimal" autocomplete="off" maxlength="20" value="${esc(value ?? '')}"></div>`;
const show0 = n => n ? String(n).replace('.', ',') : '';

const hasNumbers = t => kost.regnKalkyle(t.data).sumPerKm > 0; // uten kilometer finnes ingen egen kostnad per km


// Innkjørt beløp per bil i en måned mot utgiftene, med samlet fortjeneste nederst.
function profitSection(trucks, common, year, { month, income, form = null, saved = false }) {
  const rows = trucks.map(t => { const u = kost.utgift(t, month, common, year); return { t, inn: income.get(t.id) ?? null, ut: u.kr, kilde: u.kilde }; }), s = kost.fortjeneste(rows);
  const plus = n => `<strong${n < 0 ? ' class="off"' : ''}>${kr(n)}</strong>`, name = monthName(month);
  return `<section class="card smal" id="innkjort"><h2>Innkjørt og fortjeneste</h2><p class="muted">Skriv det hver bil har kjørt inn i måneden, uten mva. La feltet stå tomt hvis du ikke har tallet ennå.</p>
<form method="get" action="/kostnader#innkjort"><div class="row"><div><label for="inn-maned">Måned</label><input id="inn-maned" name="maned" type="month" required max="2100-12" value="${month}"></div><div><button class="go">Vis måneden</button></div></div></form>
${note('ok', saved ? `Innkjørt for ${name.toLowerCase()} er lagret.` : '')}
<form method="post" action="/kostnader/innkjort" autocomplete="off"><input type="hidden" name="maned" value="${month}"><h2 class="hint">${name}</h2>
<div class="wrap"><table><thead><tr><th>Lastebil</th><th>Innkjørt, kr</th><th>Utgifter</th><th>Fortjeneste</th></tr></thead><tbody>${rows.map(({ t, inn, ut, kilde }) => `<tr><td>${esc(t.reg)}</td>
<td><input name="inn-${t.id}" type="text" inputmode="decimal" maxlength="20" aria-label="Innkjørt for ${esc(t.reg)}, kr" value="${esc(form ? form.get('inn-' + t.id) ?? '' : inn === null ? '' : String(inn).replace('.', ','))}"></td><td>${ut === null ? 'Ikke fylt ut' : `${kr(ut)} (${kilde})`}</td><td>${inn === null || ut === null ? '–' : plus(inn - ut)}</td></tr>`).join('')}
<tr><td><strong>Sum</strong></td><td><strong>${s.antall ? kr(s.inn) : '–'}</strong></td><td><strong>${s.antall ? kr(s.ut) : '–'}</strong></td><td>${s.antall ? plus(s.rest) : '–'}</td></tr></tbody></table></div><button class="go">Lagre og regn ut</button></form>
${s.antall ? `<p class="${s.rest < 0 ? 'err' : 'ok'}">${s.rest < 0 ? 'Underskudd' : 'Fortjeneste'} i ${name.toLowerCase()}: ${kr(Math.abs(s.rest))}. Innkjørt ${kr(s.inn)} minus utgifter ${kr(s.ut)}.${s.prosent !== null && s.rest >= 0 ? ` Det er ${s.prosent.toLocaleString('nb-NO', { maximumFractionDigits: 1 })} % av det som er kjørt inn.` : ''}</p>` : ''}
${s.antall && s.antall < trucks.length ? `<p class="hint">Summen gjelder ${s.antall} av ${trucks.length} biler. Resten mangler innkjørt beløp eller utgifter.</p>` : ''}</section>`;
}

function costPage(me, trucks, suggested, common, year, profit, { error = '', ok = '', reg = '', km = null, aar = null } = {}) {
  const rows = trucks.map(t => {
    const c = kost.regnKalkyle(t.data), last = t.months[0], m = last && kost.regnManed(last);
    return `<tr><td><a href="/kostnader/${t.id}">${esc(t.reg)}</a></td><td>${c.sum ? kr(c.sum) : 'Ikke fylt ut'}</td>${hasNumbers(t) ? `<td>${krKm(c.bilPerKm)}</td><td>${krKm(c.sumPerKm)}</td>` : `<td colspan="2">${common ? krKm(common) + ' (felles)' : '–'}</td>`}<td>${last ? `${monthName(last.month)}: ${kr(m.sum)}` : 'Ingen måneder ført'}</td><td>${last ? krKm(m.sumPerKm) : '–'}</td></tr>`;
  }).join('');
  const shares = trucks.map(t => kost.fasteBelop(t.data, year)), used = Object.keys(kost.FASTE_BELOP).filter(k => shares.some(s => s.deler[k]));
  const monthly = used.length ? `<h2>Faste beløp per måned</h2><p class="muted">Diesel, dekk og service kommer i tillegg.${year ? ` Summen per km er regnet ut fra ${nok(year)} km i året.` : ''}</p>
<div class="wrap"><table><thead><tr><th>Lastebil</th>${used.map(k => `<th>${kost.FASTE_BELOP[k]}</th>`).join('')}<th>Sum per måned</th>${year ? '<th>Sum per km</th>' : ''}</tr></thead><tbody>${trucks.map((t, i) => `<tr><td>${esc(t.reg)}</td>${used.map(k => `<td>${shares[i].deler[k] ? kr(shares[i].deler[k]) : '–'}</td>`).join('')}<td><strong>${kr(shares[i].sum)}</strong></td>${year ? `<td>${krKm(shares[i].perKm)}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '';
  return html('Bilkostnader', `${topBar(me)}<main class="page"><h1>Bilkostnader</h1><p class="muted">Hva hver lastebil koster per måned og per kilometer. Alle beløp er uten mva. Bare administrator ser dem.</p>${note('err', error)}${note('ok', ok)}
<form class="card" method="post" action="/kostnader/km" autocomplete="off"><h2>Felles tall for lastebilene</h2><p class="muted">Kostnaden per km brukes for biler der du ikke har fylt ut kilometer per måned. Kilometer per år brukes til å regne om mellom måned og km.</p>
${numField('felles', 'km', 'Kostnad, kr per km', km ?? show0(common))}${numField('aar', 'aar', 'Kilometer per år for hver bil', aar ?? show0(year))}<button class="go">Lagre</button>
${common && year ? `<p class="hint">Ved ${nok(year)} km i året koster hver bil ${kr(common * year / 12)} per måned med denne kostnaden per km.</p>` : ''}</form>
${trucks.length ? `<div class="wrap"><table><thead><tr><th>Lastebil</th><th>Beregnet per måned</th><th>Per km uten sjåfør</th><th>Per km med sjåfør</th><th>Siste førte måned</th><th>Per km</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}${monthly}${trucks.length ? profitSection(trucks, common, year, profit) : ''}
<form class="card" method="post" action="/kostnader/ny" autocomplete="off"><h2>Legg til en lastebil</h2><label for="reg">Registreringsnummer</label><input id="reg" name="reg" required maxlength="15" value="${esc(reg)}"${suggested.length ? ' list="biler"' : ''}>
${suggested.length ? `<datalist id="biler">${suggested.map(s => `<option value="${esc(s)}">`).join('')}</datalist><p class="hint muted">Fra DDD-mappene dine: ${suggested.map(esc).join(', ')}</p>` : ''}<button class="go">Legg til</button></form></main>`);
}

function truckPage(me, t, common, year, thisMonth, { error = '', ok = '', form = null, monthForm = null } = {}) {
  const v = t.data, c = kost.regnKalkyle(v), row = (l, n, cls = '') => `<dt${cls}>${l}</dt><dd${cls}>${n}</dd>`, big = ' class="big"';
  const inputs = keys => keys.map(k => numField('k-' + k, k, kost.KALKYLE[k], form ? form.get(k) : show0(v[k]))).join('');

  const shared = common && !hasNumbers(t) ? `<p class="hint">Fyll ut kostnadene og kilometer per måned for å få bilens egen kostnad per km. Til da gjelder den felles kostnaden, ${krKm(common)} per km.</p>` : '';

  const share = kost.fasteBelop(v, year), parts = Object.entries(share.deler);
  const monthly = parts.length ? `<h2>Faste beløp per måned</h2><dl>${parts.map(([k, n]) => row(kost.FASTE_BELOP[k], kr(n))).join('') + row('Sum per måned', kr(share.sum), big) + (year ? row(`Per km ved ${nok(year)} km i året`, krKm(share.perKm)) : '')}</dl>` : '';
  const mv = (k, d = '') => monthForm ? monthForm.get(k) : d;
  const months = t.months.map(m => { const r = kost.regnManed(m); return `<tr><td>${monthName(m.month)}</td><td>${nok(m.km)}</td><td>${kr(m.fast)}</td><td>${kr(m.diesel)}</td><td>${kr(m.verksted)}</td><td>${kr(m.bom)}</td><td>${kr(m.sjafor)}</td><td><strong>${kr(r.sum)}</strong></td><td>${krKm(r.bilPerKm)}</td><td>${krKm(r.sumPerKm)}</td>
<td><details><summary>Slett</summary><form method="post" action="/kostnader/${t.id}/slett-maned"><input type="hidden" name="maned" value="${m.month}"><button aria-label="Slett ${monthName(m.month)}">Ja, slett</button></form></details></td></tr>`; }).join('');
  return html(t.reg, `${topBar(me)}<main class="page"><p><a href="/kostnader">Alle lastebiler</a></p><h1>${esc(t.reg)}</h1>${note('err', error)}${note('ok', ok)}
<div class="cols"><form class="card" method="post" action="/kostnader/${t.id}" autocomplete="off"><h2>Hva koster bilen?</h2><p class="muted">Skriv beløp uten mva. La feltet stå tomt hvis det ikke gjelder.</p>
<h2 class="hint">Faste kostnader</h2>${inputs(Object.keys(kost.FAST))}<h2 class="hint">Kjøring</h2>${inputs(['km', 'forbruk', 'dieselpris', 'dekk', 'service', 'bom'])}<h2 class="hint">Sjåfør</h2>${inputs(['sjafor', 'diett'])}<button class="go">Lagre og regn ut</button></form>
<section class="card"><h2>Beregnet per måned</h2><dl>${row('Faste kostnader', kr(c.fast)) + row('Diesel', kr(c.diesel)) + row('Dekk', kr(c.dekk)) + row('Service og reparasjoner', kr(c.service)) + row('Bom og ferge', kr(c.bom))
  + row('Bilen uten sjåfør', kr(c.bil)) + row('Sjåfør med diett', kr(c.sjafor)) + row('Sum per måned', kr(c.sum), big) + row('Per km uten sjåfør', krKm(c.bilPerKm)) + row('Per km med sjåfør', krKm(c.sumPerKm), big)}</dl>${shared}${monthly}</section></div>
<form class="card" method="post" action="/kostnader/${t.id}/maned" autocomplete="off"><h2>Før en måned</h2><p class="muted">Skriv det bilen faktisk brukte. Faste kostnader, lønn og diett hentes fra skjemaet over. Fører du samme måned på nytt, erstattes den.</p><div class="row">
<div><label for="maned">Måned</label><input id="maned" name="maned" type="month" required max="2100-12" value="${esc(mv('maned', thisMonth))}"></div>${Object.entries(kost.MANED).map(([k, l]) => numField('m-' + k, k, l, mv(k))).join('')}</div><button class="go">Lagre måneden</button></form>
${months ? `<div class="wrap"><table><thead><tr><th>Måned</th><th>Km</th><th>Fast</th><th>Diesel</th><th>Dekk og verksted</th><th>Bom og ferge</th><th>Sjåfør</th><th>Sum</th><th>Per km uten sjåfør</th><th>Per km med sjåfør</th><th></th></tr></thead><tbody>${months}</tbody></table></div>` : ''}
<form class="card" method="post" action="/kostnader/${t.id}/tidligere" autocomplete="off"><h2>Tidligere registreringsnummer</h2><p class="muted">Har bilen skiftet nummer, legges avregninger på det gamle nummeret på denne bilen. La feltet stå tomt hvis den ikke har det.</p><label for="former">Registreringsnummer</label><input id="former" name="former" maxlength="15" value="${esc(t.former)}"><button class="go">Lagre nummeret</button></form>
<details class="card"><summary>Slett ${esc(t.reg)}</summary><p class="hint">Bilen og ${t.months.length === 1 ? 'den ene måneden' : `alle ${t.months.length} månedene`} som er ført, blir borte, og det samme gjør innkjørte beløp. Det kan ikke angres.</p><form class="drop" method="post" action="/kostnader/${t.id}/slett"><button>Ja, slett bilen</button></form></details></main>`);
}

// ---- Bilregnskap: en mappe per lastebil med innkjørt, diesel og fortjeneste for hver måned i året ----
const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
const ledgerRows = (t, aar, common, year) => MONTHS.map(mm => {
  const month = `${aar}-${mm}`, u = kost.utgift(t, month, common, year);
  return { mm, month, inn: t.income[month] ?? null, ut: u.kr, d: kost.dieselI(t, month) };
});
const colored = n => `<strong${n < 0 ? ' class="off"' : ''}>${kr(n)}</strong>`;
// first er det første året med noe i. Tomme år før det vises ikke.
const yearNav = (base, aar, first) => `<nav class="tabs" aria-label="Velg år">${[aar - 1, aar, aar + 1].filter(y => y >= Math.min(first, aar) && y <= 2099).map(y => `<a href="${base}?aar=${y}"${y === aar ? ' aria-current="page"' : ''}>${y}</a>`).join('')}</nav>`;

// Alle bilene samlet, med lønn og årlige utgifter som ikke hører til en bestemt bil. Lønnen teller i måneder der minst én bil har innkjørt.
// yearly er regnskapshonorar, revisjon, innleid arbeidskraft og andre utgifter for hele året. De trekkes fra én gang, når året har minst én måned med innkjørt.
function summary(trucks, aar, common, year, office, yearly = null) {
  const biler = trucks.map(t => { const rows = ledgerRows(t, aar, common, year); return { t, rows, s: kost.fortjeneste(rows) }; });
  const perMonth = office ? office.pay * (1 + office.social / 100) : 0;
  const months = MONTHS.map((mm, i) => { const s = kost.fortjeneste(biler.map(b => b.rows[i])), pay = s.antall ? perMonth : 0; return { month: `${aar}-${mm}`, antall: s.antall, inn: s.inn, biler: s.ut, pay, ut: s.ut + pay, rest: s.rest - pay }; });
  const sum = k => months.reduce((n, m) => n + m[k], 0);
  const antall = months.filter(m => m.antall).length, honorar = antall && yearly ? yearly.honorar : 0, revisjon = antall && yearly ? yearly.revisjon : 0, innleid = antall && yearly ? yearly.innleid : 0, andre = antall && yearly ? yearly.andre : 0, once = honorar + revisjon + innleid + andre;
  return { biler, months, perMonth, antall, inn: sum('inn'), ut: sum('ut') + once, utBiler: sum('biler'), pay: sum('pay'), honorar, revisjon, innleid, andre, once, rest: sum('rest') - once };
}

function summaryPage(me, sum, aar, first, office, yearly, { error = '', saved = false, form = null, yearForm = null } = {}) {
  const value = k => esc(form ? form.get(k) ?? '' : office ? String(office[k]).replace('.', ',') : ''), count = n => n === 1 ? '1 måned' : `${n} måneder`;
  const yearValue = k => esc(yearForm ? yearForm.get(k) ?? '' : yearly?.[k] ? String(yearly[k]).replace('.', ',') : '');
  const onceRow = (label, n) => `<tr><td>${label}</td><td>–</td><td>${kr(n)}</td><td>${n ? colored(-n) : '–'}</td></tr>`;
  const truckRows = sum.biler.map(({ t, s }) => `<tr><td><a href="/regnskap/${t.id}?aar=${aar}">${esc(t.reg)}</a></td>${s.antall ? `<td>${kr(s.inn)}</td><td>${kr(s.ut)}</td><td>${colored(s.rest)}</td>` : '<td>–</td>'.repeat(3)}</tr>`).join('');
  const monthRows = sum.months.map(m => `<tr><td>${monthName(m.month).split(' ')[0]}</td>${m.antall ? `<td>${kr(m.inn)}</td><td>${kr(m.biler)}</td><td>${kr(m.pay)}</td><td>${kr(m.ut)}</td><td>${colored(m.rest)}</td>` : '<td>–</td>'.repeat(5)}</tr>`).join('');
  return html('Lønn og samlet resultat', `${topBar(me)}<main class="page"><p><a href="/regnskap?aar=${aar}">Alle mappene</a></p><h1>Lønn og samlet resultat</h1>${note('err', error)}${note('ok', saved ? 'Lagret og regnet ut.' : '')}${yearNav('/regnskap/samlet', aar, first)}
<section class="card smal"><h2>Alle mappene ${aar}</h2><div class="wrap"><table><thead><tr><th>Mappe</th><th>Inntekter</th><th>Utgifter</th><th>Resultat</th></tr></thead><tbody>${truckRows}
<tr><td>Lønn og sosiale utgifter</td><td>–</td><td>${kr(sum.pay)}</td><td>${sum.pay ? colored(-sum.pay) : '–'}</td></tr>
${onceRow('Regnskapshonorar', sum.honorar)}${onceRow('Revisjon', sum.revisjon)}${onceRow('Innleid arbeidskraft', sum.innleid)}${onceRow('Andre utgifter', sum.andre)}
<tr><td><strong>Totalt</strong></td><td><strong>${kr(sum.inn)}</strong></td><td><strong>${kr(sum.ut)}</strong></td><td>${colored(sum.rest)}</td></tr></tbody></table></div>
${sum.antall ? `<p class="${sum.rest < 0 ? 'err' : 'ok'}">${sum.rest < 0 ? 'Underskudd' : 'Fortjeneste'} så langt i ${aar}: ${kr(Math.abs(sum.rest))}. Summen tar bare med måneder der innkjørt er fylt ut.</p>` : `<p class="muted">Ingen innkjørte beløp i ${aar}.</p>`}</section>
<section class="card"><h2>Lønn ${aar}</h2><p class="muted">Lønn som ikke hører til en bestemt bil. Den trekkes fra i hver måned der minst én bil har innkjørt.</p>
<form method="post" action="/regnskap/samlet" autocomplete="off"><input type="hidden" name="aar" value="${aar}"><label for="pay">Lønn per måned, kr</label><input id="pay" name="pay" type="text" inputmode="decimal" maxlength="20" value="${value('pay')}"><label for="social">Sosiale utgifter, prosent av lønnen</label><input id="social" name="social" type="text" inputmode="decimal" maxlength="10" value="${value('social')}"><button class="go">Lagre og regn ut</button></form>
${sum.perMonth ? `<p class="hint">${kr(sum.perMonth)} per måned med sosiale utgifter, ${kr(sum.pay)} for ${count(sum.antall)}. Gjelder ${aar} og årene etter, til du skriver noe annet der.</p>` : ''}</section>
<section class="card"><h2>Utgifter for hele året ${aar}</h2><p class="muted">Skriv beløpet for hele året, uten mva. Det trekkes fra én gang og gjelder bare ${aar}. Innleid sjåfør som alt ligger på en bil, skal ikke føres her også. Andre utgifter er det som ikke er ført på en bil eller en annen linje.</p>
<form method="post" action="/regnskap/samlet/aarlig" autocomplete="off"><input type="hidden" name="aar" value="${aar}"><label for="honorar">Regnskapshonorar for året, kr</label><input id="honorar" name="honorar" type="text" inputmode="decimal" maxlength="20" value="${yearValue('honorar')}"><label for="revisjon">Revisjon for året, kr</label><input id="revisjon" name="revisjon" type="text" inputmode="decimal" maxlength="20" value="${yearValue('revisjon')}"><label for="innleid">Innleid arbeidskraft for året, kr</label><input id="innleid" name="innleid" type="text" inputmode="decimal" maxlength="20" value="${yearValue('innleid')}"><label for="andre">Andre utgifter for året, kr</label><input id="andre" name="andre" type="text" inputmode="decimal" maxlength="20" value="${yearValue('andre')}"><button class="go">Lagre og regn ut</button></form></section>
<section class="card smal"><h2>Måned for måned</h2><div class="wrap"><table><thead><tr><th>Måned</th><th>Inntekter</th><th>Utgifter på bilene</th><th>Lønn</th><th>Sum utgifter</th><th>Resultat</th></tr></thead><tbody>${monthRows}${sum.once ? `<tr><td>Utgifter for hele året</td>${'<td>–</td>'.repeat(3)}<td>${kr(sum.once)}</td><td>${colored(-sum.once)}</td></tr>` : ''}<tr><td><strong>Sum så langt</strong></td><td><strong>${kr(sum.inn)}</strong></td><td><strong>${kr(sum.utBiler)}</strong></td><td><strong>${kr(sum.pay)}</strong></td><td><strong>${kr(sum.ut)}</strong></td><td>${colored(sum.rest)}</td></tr></tbody></table></div></section></main>`);
}

function ledgerListPage(me, trucks, aar, common, year, error = '', waiting = 0, first = aar, office = null, yearly = null) {
  const total = summary(trucks, aar, common, year, office, yearly);
  const all = `<a class="card tile" href="/regnskap/samlet?aar=${aar}"><svg viewBox="0 0 44 44" aria-hidden="true"><path d="M3 9h14l4 5h20v23H3z" fill="none" stroke="#e5372c" stroke-width="3" stroke-linejoin="round"/></svg><h2>Lønn og samlet resultat</h2>${total.antall ? `<p>${total.rest < 0 ? 'Underskudd' : 'Fortjeneste'}: ${colored(total.rest)}</p><p class="muted">Alle bilene, lønn og andre utgifter i ${aar}</p>` : `<p class="muted">Ingen innkjørte beløp i ${aar}</p>`}</a>`;
  const tiles = trucks.map(t => {
    const s = kost.fortjeneste(ledgerRows(t, aar, common, year));
    return `<a class="card tile" href="/regnskap/${t.id}?aar=${aar}"><svg viewBox="0 0 44 44" aria-hidden="true"><path d="M3 9h14l4 5h20v23H3z" fill="none" stroke="#e5372c" stroke-width="3" stroke-linejoin="round"/></svg><h2>${esc(t.reg)}</h2>${s.antall ? `<p>${s.rest < 0 ? 'Underskudd' : 'Fortjeneste'}: ${colored(s.rest)}</p><p class="muted">${s.antall === 1 ? '1 måned' : `${s.antall} måneder`} ført i ${aar}</p>` : `<p class="muted">Ingen innkjørte beløp i ${aar}</p>`}</a>`;
  }).join('');
  return html('Bilregnskap', `${topBar(me)}<main class="page"><h1>Bilregnskap</h1><p class="muted">Åpne mappen til en lastebil for å skrive inn innkjørt og drivstoff. Bare administrator ser dem.</p>${note('err', error)}${yearNav('/regnskap', aar, first)}
${trucks.length ? `<div class="tiles">${tiles}${all}</div>` : '<p>Ingen lastebiler er lagt inn. <a href="/kostnader">Legg dem til i Bilkostnader.</a></p>'}
<section class="card"><h2>Avregninger</h2><p class="muted">Legg inn avregningen som PDF, så fordeles innkjørt på riktig bil og måned.${waiting ? ` <strong>${waiting} venter på godkjenning.</strong>` : ''}</p><p class="open"><a class="go" href="/regnskap/avregning">Åpne avregninger</a></p></section>
<section class="card"><h2>Drivstoff</h2><p class="muted">Legg inn rapportene fra drivstoffkortet, så fordeles fyllingene på riktig bil og måned.</p><p class="open"><a class="go" href="/regnskap/drivstoff">Åpne drivstoff</a></p></section></main>`);
}

const ORE = new Intl.NumberFormat('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), krOre = n => `${Number.isInteger(n) ? nok(n) : ORE.format(n)} kr`;
const regKey = s => s.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
// Boksen for automatisk henting: ikke koblet til, venter på godkjenning hos Microsoft, eller koblet til.
function mailBox({ box, login, failed }) {
  const act = (what, label, cls = '') => `<form method="post" action="/regnskap/avregning/epost/${what}"><button${cls}>${label}</button></form>`;
  const when = n => new Intl.DateTimeFormat('nb-NO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Oslo' }).format(n);
  const body = login ? `<ol><li>Logg inn hos Microsoft med adressen som mottar avregningene.</li><li>Kontroller at tilgangen bare gjelder å lese e-post, og godta.</li></ol><p class="open"><a class="go" href="${esc(login)}">Logg inn hos Microsoft</a></p><div class="drop">${act('avbryt', 'Avbryt')}</div>`

    : box?.refresh ? `<p class="muted">Koblet til. Portalen ser etter nye avregninger i mappen «Avregning» hvert kvarter. Du godkjenner beløpene som før.</p><p class="hint">Sist sjekket: ${box.checked ? esc(when(box.checked)) : 'ikke ennå'}</p><div class="open">${act('hent', 'Hent nå')}${act('fra', 'Koble fra')}</div>`
    : `<p class="muted">Portalen kan hente nye avregninger fra mappen «Avregning» i e-posten. Den får bare lese, og du gir tilgangen selv hos Microsoft.</p><details${box?.client ? '' : ' open'}><summary>Program og katalog hos Microsoft</summary><form method="post" action="/regnskap/avregning/epost/koble" autocomplete="off" id="koble"><label for="client">Program-ID (klient)</label><input id="client" name="client" required maxlength="36" value="${esc(box?.client || '')}"><label for="tenant">Katalog-ID (leietaker)</label><input id="tenant" name="tenant" required maxlength="36" value="${esc(box?.tenant || '')}"></form></details><button class="go" form="koble">Koble til e-posten</button>`;
  return `<section class="card"><h2>Automatisk henting</h2>${note('err', box?.error)}${body}
${failed.length ? `<h2 class="drop">Kunne ikke leses</h2><ul>${failed.map(x => `<li>${esc(x.error)}</li>`).join('')}</ul><div class="drop">${act('skjul', 'Skjul listen')}</div>` : ''}</section>`;
}

function settlementPage(me, waiting, done, trucks, mail, { error = '', ok = '' } = {}) {
  const act = (s, what, label, cls = '') => `<form method="post" action="/regnskap/avregning/${s.id}/${what}"><button${cls} aria-label="${label} avregning ${esc(s.nr)}">${label}</button></form>`;
  const pending = waiting.map(s => {
    const rows = s.lines.filter(l => l.reg).map(l => { const t = trucks.find(x => regKey(x.reg) === l.reg), before = t?.income[s.month] || 0;
      return `<tr><td>${esc(t ? t.reg : l.reg)}${l.was ? ` <span class="muted">(før ${esc(l.was)})</span>` : ''}</td><td>${krOre(l.amount)}</td><td>${t ? !before ? 'Legges inn som innkjørt' : before === l.amount ? 'Står der fra før. Telles bare én gang.' : `<label for="v-${s.id}-${l.reg}">Du har ført ${krOre(before)} fra før</label><select id="v-${s.id}-${l.reg}" name="valg-${l.reg}" required><option value="">Velg</option><option value="erstatt">Bytt til ${krOre(l.amount)}</option><option value="legg">Legg sammen: ${krOre(Math.round((before + l.amount) * 100) / 100)}</option><option value="behold">Behold ${krOre(before)}</option></select>` : '<span class="off">Ikke i Bilkostnader. Tas ikke med.</span>'}</td></tr>`; }).join('');
    const rest = s.lines.find(l => !l.reg);
    return `<section class="card smal"><h2>Avregning ${esc(s.nr)}, ${monthName(s.month).toLowerCase()}</h2><p class="muted"><a href="/regnskap/avregning/${s.id}/fil">${esc(s.name)}</a>. Total ${krOre(s.total)} uten mva.</p>
<form method="post" action="/regnskap/avregning/${s.id}/godkjenn">${rows ? `<div class="wrap"><table><thead><tr><th>Bil</th><th>Beløp</th><th>${esc(monthName(s.month))}</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
${rest ? `<label for="uten-${s.id}">${krOre(rest.amount)} står uten bil. Hvor skal det?</label><select id="uten-${s.id}" name="uten" required><option value="">Velg</option><option value="del">Del likt på bilene med innkjørt i ${monthName(s.month).toLowerCase()}</option>${trucks.map(t => `<option value="${t.id}">${esc(t.reg)}</option>`).join('')}<option value="nei">Ikke ta det med</option></select>` : ''}
<button class="go">Godkjenn og legg inn</button></form><div class="drop">${act(s, 'fjern', 'Fjern')}</div></section>`;
  }).join('');
  const rows = done.map(s => `<tr><td><a href="/regnskap/avregning/${s.id}/fil">${esc(s.nr)}</a></td><td>${esc(monthName(s.month))}</td><td>${krOre(s.total)}</td><td>${s.posts.map(p => `${esc(p.reg)}: ${krOre(p.amount)}`).join('<br>') || 'Ingen'}${s.left ? `<br><span class="off">Ikke lagt inn: ${krOre(s.left)}</span>` : ''}</td><td>${act(s, 'angre', 'Angre')}</td></tr>`).join('');
  return html('Avregninger', `${topBar(me)}<main class="page"><p><a href="/regnskap">Alle mappene</a></p><h1>Avregninger</h1>${note('err', error)}${note('ok', ok)}
<section class="card"><h2>Legg inn avregninger</h2><p class="muted">Velg én eller flere PDF-er. Du ser beløpene per bil og godkjenner før noe legges inn. Samme avregning kan ikke legges inn to ganger.</p><input type="file" id="filer" accept=".pdf" multiple hidden aria-label="Avregninger"><button class="go" id="lastopp" disabled>Velg PDF-er</button><p id="status" class="hint" role="status"></p></section>
${pending}${mailBox(mail)}${rows ? `<h2>Lagt inn</h2><div class="wrap"><table><thead><tr><th>Nr.</th><th>Måned</th><th>Total</th><th>Fordelt på</th><th>Endre</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}</main><script src="/avregningopp.js"></script>`);
}

function ledgerPage(me, t, aar, common, year, { error = '', saved = false, form = null } = {}) {
  const rows = ledgerRows(t, aar, common, year), s = kost.fortjeneste(rows), sum = (l, f) => l.reduce((n, r) => n + f(r), 0), done = rows.filter(r => r.inn !== null && r.ut !== null);
  const cell = (name, label, value) => `<input name="${name}" type="text" inputmode="decimal" maxlength="20" aria-label="${label}" value="${esc(form ? form.get(name) ?? '' : value === null ? '' : String(value).replace('.', ','))}">`;
  const body = rows.map(({ mm, month, inn, ut, d }) => { const name = monthName(month), other = ut === null ? null : ut - (d.kr || 0); return `<tr><td>${name.split(' ')[0]}</td><td>${cell('inn-' + mm, `Innkjørt i ${name.toLowerCase()}, kr`, inn)}</td>
<td>${d.kr === null ? '–' : d.kilde === 'ført' ? `${kr(d.kr)} (ført)` : cell('diesel-' + mm, `Drivstoff i ${name.toLowerCase()}, kr`, d.kilde === 'egen' ? d.egen ?? d.kr : d.kilde === 'hentet' ? null : Math.round(d.kr)) + `<small>${d.kilde === 'egen' ? '<strong>Endret</strong>' : d.kilde === 'hentet' ? '' : 'Beregnet'}${d.hentet === undefined ? '' : ` + ${kr(d.hentet)} fra rapport`}</small>`}</td><td>${other === null ? '–' : kr(other)}</td><td>${ut === null ? '–' : kr(ut)}</td><td>${inn === null || ut === null ? '–' : colored(inn - ut)}</td></tr>`; }).join('');
  const total = s.antall ? `<td><strong>${kr(s.inn)}</strong></td><td><strong>${kr(sum(done, r => r.d.kr || 0))}</strong></td><td><strong>${kr(sum(done, r => r.ut - (r.d.kr || 0)))}</strong></td><td><strong>${kr(s.ut)}</strong></td><td>${colored(s.rest)}</td>` : '<td>–</td>'.repeat(5);
  return html(`Bilregnskap ${t.reg}`, `${topBar(me)}<main class="page"><p><a href="/regnskap?aar=${aar}">Alle mappene</a></p><h1>${esc(t.reg)}</h1>${note('err', error)}${note('ok', saved ? 'Lagret og regnet ut.' : '')}${yearNav('/regnskap/' + t.id, aar, t.first)}
<section class="card smal"><h2>Innkjørt, utgifter og fortjeneste ${aar}</h2><p class="muted">Skriv beløp uten mva. Drivstoff er fylt ut med det beregnede beløpet. Skriv over det for å endre en måned. Tømmer du feltet, kommer det beregnede beløpet tilbake. Fyllinger fra rapporter legges til det du skriver, og erstatter det beregnede.</p>
<form method="post" action="/regnskap/${t.id}" autocomplete="off"><input type="hidden" name="aar" value="${aar}"><div class="wrap"><table><thead><tr><th>Måned</th><th>Innkjørt, kr</th><th>Drivstoff, kr</th><th>Andre utgifter</th><th>Sum utgifter</th><th>Fortjeneste</th></tr></thead><tbody>${body}<tr><td><strong>Sum så langt</strong></td>${total}</tr></tbody></table></div><button class="go">Lagre og regn ut</button></form>
${s.antall ? `<p class="${s.rest < 0 ? 'err' : 'ok'}">${s.rest < 0 ? 'Underskudd' : 'Fortjeneste'} så langt i ${aar}: ${kr(Math.abs(s.rest))}. Summen tar bare med måneder der innkjørt er fylt ut.</p>` : ''}
<p class="hint">Andre utgifter er leasing, tralle, forsikring, bom, dekk, service, lønn og diett. De endrer du i <a href="/kostnader/${t.id}">Bilkostnader</a>.${t.fills?.some(x => !isFuel(x)) ? ' Veiavgift fra rapporter erstatter avgiftene i månedene den gjelder.' : ''}</p></section>
${t.settled?.length ? `<section class="card"><h2>Avregninger ${aar}</h2><ul class="files">${t.settled.map(s => `<li><a href="/regnskap/avregning/${s.id}/fil">${esc(s.name)}</a><span class="muted">${esc(monthName(s.month))}</span><strong>${krOre(s.amount)}</strong></li>`).join('')}</ul></section>` : ''}
${t.fills?.length ? `<section class="card smal"><details><summary>${t.fills.length} ${lineWord(t.fills)} fra rapporter i ${aar}</summary><div class="wrap"><table><thead><tr><th>Dato</th><th>Sted</th><th>Vare</th><th>Liter</th><th>Beløp</th></tr></thead><tbody>${t.fills.map(x => `<tr><td>${x.day.split('-').reverse().join('.')}</td><td>${esc(x.place)}</td><td>${esc(x.product)}</td><td>${isFuel(x) ? nok(x.liters) : '–'}</td><td>${krOre(x.nok)}</td></tr>`).join('')}</tbody></table></div></details></section>` : ''}</main>`);
}

const perCurrency = list => { const m = new Map(); for (const x of list) m.set(x.currency, (m.get(x.currency) || 0) + x.amount); return [...m].map(([c, n]) => c === 'NOK' ? krOre(Math.round(n * 100) / 100) : `${ORE.format(n)} ${esc(c)}`).join(' + '); };
const isFuel = x => x.kind !== 'vei', lineWord = (list, n = list.length) => list.every(isFuel) ? (n === 1 ? 'fylling' : 'fyllinger') : (n === 1 ? 'linje' : 'linjer');
// Drivstoff og veiavgift hver for seg, for eksempel «800 kr» og «Veiavgift: 50 kr».
const amountsOf = list => { const fuel = list.filter(isFuel), toll = list.filter(x => !isFuel(x)); return [fuel.length ? perCurrency(fuel) : '', toll.length ? `Veiavgift: ${perCurrency(toll)}` : ''].filter(Boolean).join('<br>'); };
const monthList = list => [...new Set(list.map(x => x.month))].sort().map(monthName).join(', ');
// groups er fyllinger som venter, samlet per bil. Ukjente biler og kort har ingen truck.
function fuelPage(me, { groups, foreign, batches, trucks }, { error = '', ok = '', form = null } = {}) {
  const opt = (name, value, label) => `<option value="${value}"${form?.get(name) === value ? ' selected' : ''}>${label}</option>`;
  const rows = groups.map(g => { const name = g.field;
    const pick = !g.truck ? `<select name="${name}" aria-label="Bil for ${esc(g.label)}" required><option value="">Velg</option>${opt(name, 'nei', 'Ikke ta med')}${trucks.map(t => opt(name, String(t.id), `Legg på ${esc(t.reg)}`)).join('')}</select>`
      : `<select name="${name}" aria-label="Valg for ${esc(g.truck.reg)}" required>${g.before ? `<option value="">Velg</option>${opt(name, 'legg', `Legg til de ${kr(g.before)} som står der`)}${opt(name, 'bytt', `Bytt ut de ${kr(g.before)} som står der`)}` : opt(name, 'legg', 'Legg inn')}${opt(name, 'nei', 'Ikke ta med')}</select>`;
    return `<tr><td>${g.truck ? esc(g.truck.reg) : `${esc(g.label)}<br><span class="off">Ikke i Bilkostnader</span>`}${g.was ? ` <span class="muted">(også ${esc(g.was)})</span>` : ''}</td><td>${g.fills.length}</td><td>${amountsOf(g.fills)}</td><td>${monthList(g.fills)}</td><td>${pick}</td></tr>`; }).join('');
  const currency = foreign.map(x => `<label for="nok-${esc(x.invoice)}">Faktura ${esc(x.invoice)}, ${ORE.format(x.gross)} ${esc(x.currency)} med mva.</label><input id="nok-${esc(x.invoice)}" name="nok-${esc(x.invoice)}" type="text" inputmode="decimal" maxlength="20" required value="${esc(form ? form.get('nok-' + x.invoice) ?? '' : x.nok ? String(x.nok).replace('.', ',') : '')}">`).join('');
  const done = batches.map(b => `<tr><td>${esc(b.when)}</td><td>${b.posts.map(p => `${esc(p.reg)}: ${krOre(Math.round(p.nok * 100) / 100)}${p.toll ? ` <span class="muted">(veiavgift ${krOre(Math.round(p.toll * 100) / 100)})</span>` : ''}`).join('<br>') || 'Ingen'}${b.skipped ? `<br><span class="off">${b.skipped} ${b.posts.some(p => p.toll) ? (b.skipped === 1 ? 'linje' : 'linjer') : b.skipped === 1 ? 'fylling' : 'fyllinger'} ikke tatt med</span>` : ''}</td><td><form method="post" action="/regnskap/drivstoff/angre"><input type="hidden" name="id" value="${b.id}"><button aria-label="Angre innleggingen ${esc(b.when)}">Angre</button></form></td></tr>`).join('');
  return html('Drivstoff fra rapporter', `${topBar(me)}<main class="page"><p><a href="/regnskap">Alle mappene</a></p><h1>Drivstoff fra rapporter</h1>${note('err', error)}${note('ok', ok)}
<section class="card"><h2>Legg inn kjøpsrapporter</h2><p class="muted">Velg rapportene fra drivstoffkortet (Excel), eller hele mappen de ligger i. Portalen finner bilen fra bilnummeret, eller fra kortnummeret når bilnummeret mangler. Du godkjenner før noe legges inn, og samme fylling telles bare én gang. Veiavgift i rapporten erstatter det faste beløpet for avgifter i måneden.</p>
<input type="file" id="filer" accept=".xlsx" multiple hidden aria-label="Kjøpsrapporter"><input type="file" id="mappe" webkitdirectory hidden aria-label="Mappe med kjøpsrapporter"><div class="open"><button class="go" data-velg="mappe" disabled>Velg mappe</button><button data-velg="filer" disabled>Velg filer</button></div><p id="status" class="hint" role="status"></p></section>
${rows ? `<section class="card smal"><h2>Venter på godkjenning</h2><p class="muted">Beløpene er uten mva.</p><form method="post" action="/regnskap/drivstoff/godkjenn" autocomplete="off"><div class="wrap"><table><thead><tr><th>Bil</th><th>Linjer</th><th>Beløp</th><th>Måneder</th><th>Hva skal gjøres</th></tr></thead><tbody>${rows}</tbody></table></div>
${currency ? `<h2 class="drop">Fakturaer i annen valuta</h2><p class="muted">Skriv «Beløp til betaling i NOK» fra hver faktura. Da regnes fyllingene om til norske kroner.</p>${currency}` : ''}<button class="go">Godkjenn og legg inn</button></form><div class="drop"><form method="post" action="/regnskap/drivstoff/fjern"><button>Fjern alt som venter</button></form></div></section>` : ''}
${done ? `<h2>Lagt inn</h2><div class="wrap"><table><thead><tr><th>Lagt inn</th><th>Fordelt på</th><th>Endre</th></tr></thead><tbody>${done}</tbody></table></div>` : ''}</main><script src="/drivstoffopp.js"></script>`);
}

const setupPage = ({ error = '', name = '', email = '' } = {}) => html('Første gang', `<main class="center"><form class="card" method="post" action="/oppstart">
<h1>AK Transport</h1><p class="muted">Første gang: lag din egen administratorkonto</p>${note('err', error)}
<label for="kode">Engangskode (står i loggen i Railway)</label><input id="kode" name="kode" autocomplete="off" required maxlength="100">
<label for="navn">Navn</label><input id="navn" name="navn" autocomplete="name" required maxlength="100" value="${esc(name)}">
<label for="epost">E-post</label><input id="epost" name="epost" type="email" autocomplete="username" required maxlength="200" value="${esc(email)}">
<label for="ny">Velg passord (minst ${MIN_PASSWORD} tegn)</label><input id="ny" name="ny" type="password" autocomplete="new-password" required minlength="${MIN_PASSWORD}" maxlength="${MAX_PASSWORD}">
<label for="ny2">Gjenta passordet</label><input id="ny2" name="ny2" type="password" autocomplete="new-password" required maxlength="${MAX_PASSWORD}">
<button class="go">Lagre og logg inn</button></form></main>`);

async function createApp({ dbFile, programFile, adminEmail, startRates = {}, resend = {}, routeKey, fetchImpl, now = Date.now }) {
  const owner = normEmail(adminEmail);
  if (!validEmail(owner)) throw new Error('ADMIN_EPOST mangler eller er ugyldig.');
  const db = new DatabaseSync(dbFile);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','user')), blocked INTEGER NOT NULL DEFAULT 0, must_change INTEGER NOT NULL DEFAULT 0, last_login INTEGER);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created INTEGER NOT NULL, seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS rates (name TEXT PRIMARY KEY, value REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS timesheets (id INTEGER PRIMARY KEY, folder TEXT NOT NULL, name TEXT NOT NULL, saved INTEGER NOT NULL, data BLOB NOT NULL, UNIQUE (folder, name));
    CREATE TABLE IF NOT EXISTS ddd_files (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('card','vu')), folder TEXT NOT NULL, name TEXT NOT NULL, saved INTEGER NOT NULL,
      hash TEXT NOT NULL UNIQUE, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS trucks (id INTEGER PRIMARY KEY, reg TEXT NOT NULL UNIQUE, data TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS truck_months (truck_id INTEGER NOT NULL REFERENCES trucks(id) ON DELETE CASCADE, month TEXT NOT NULL, km REAL NOT NULL, diesel REAL NOT NULL, verksted REAL NOT NULL,
      bom REAL NOT NULL, fast REAL NOT NULL, sjafor REAL NOT NULL, PRIMARY KEY (truck_id, month));
    CREATE TABLE IF NOT EXISTS truck_income (truck_id INTEGER NOT NULL REFERENCES trucks(id) ON DELETE CASCADE, month TEXT NOT NULL, amount REAL NOT NULL, PRIMARY KEY (truck_id, month));
    CREATE TABLE IF NOT EXISTS office_yearly (year INTEGER PRIMARY KEY, honorar REAL NOT NULL, revisjon REAL NOT NULL, innleid REAL NOT NULL DEFAULT 0, andre REAL NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS office_pay (year INTEGER PRIMARY KEY, pay REAL NOT NULL, social REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS truck_diesel (truck_id INTEGER NOT NULL REFERENCES trucks(id) ON DELETE CASCADE, month TEXT NOT NULL, amount REAL NOT NULL, PRIMARY KEY (truck_id, month));
    CREATE TABLE IF NOT EXISTS fuel_batches (id INTEGER PRIMARY KEY, created INTEGER NOT NULL, replaced TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE IF NOT EXISTS fuel_posts (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, invoice TEXT NOT NULL, card TEXT NOT NULL, reg TEXT NOT NULL, day TEXT NOT NULL, month TEXT NOT NULL, product TEXT NOT NULL, place TEXT NOT NULL,
      liters REAL NOT NULL, amount REAL NOT NULL, gross REAL NOT NULL, currency TEXT NOT NULL, nok REAL, truck_id INTEGER REFERENCES trucks(id) ON DELETE SET NULL, batch INTEGER REFERENCES fuel_batches(id));
    CREATE TABLE IF NOT EXISTS fuel_cards (card TEXT PRIMARY KEY, truck_id INTEGER NOT NULL REFERENCES trucks(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS fuel_invoices (nr TEXT PRIMARY KEY, nok REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS settlements (id INTEGER PRIMARY KEY, nr TEXT NOT NULL UNIQUE, month TEXT NOT NULL, total REAL NOT NULL, name TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS settlement_lines (settlement_id INTEGER NOT NULL REFERENCES settlements(id) ON DELETE CASCADE, reg TEXT NOT NULL, amount REAL NOT NULL, PRIMARY KEY (settlement_id, reg));
    CREATE TABLE IF NOT EXISTS settlement_posts (settlement_id INTEGER NOT NULL REFERENCES settlements(id) ON DELETE CASCADE, truck_id INTEGER NOT NULL REFERENCES trucks(id) ON DELETE CASCADE, amount REAL NOT NULL, added REAL NOT NULL DEFAULT 0, PRIMARY KEY (settlement_id, truck_id));
    CREATE TABLE IF NOT EXISTS mailbox (id INTEGER PRIMARY KEY CHECK (id = 1), client TEXT, tenant TEXT, refresh TEXT, since INTEGER, checked INTEGER, error TEXT);
    CREATE TABLE IF NOT EXISTS mail_seen (id TEXT PRIMARY KEY, seen INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created INTEGER NOT NULL, used INTEGER);`);
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);

  if (!all('PRAGMA table_info(trucks)').some(c => c.name === 'former')) db.exec("ALTER TABLE trucks ADD COLUMN former TEXT NOT NULL DEFAULT ''");
  if (!all('PRAGMA table_info(fuel_posts)').some(c => c.name === 'kind')) db.exec("ALTER TABLE fuel_posts ADD COLUMN kind TEXT NOT NULL DEFAULT 'drivstoff'");
  if (!all('PRAGMA table_info(office_yearly)').some(c => c.name === 'innleid')) db.exec('ALTER TABLE office_yearly ADD COLUMN innleid REAL NOT NULL DEFAULT 0');
  if (!all('PRAGMA table_info(office_yearly)').some(c => c.name === 'andre')) db.exec('ALTER TABLE office_yearly ADD COLUMN andre REAL NOT NULL DEFAULT 0');
  if (!all('PRAGMA table_info(settlement_posts)').some(c => c.name === 'added')) db.exec('ALTER TABLE settlement_posts ADD COLUMN added REAL NOT NULL DEFAULT 0');

  // Førstegangssiden finnes bare så lenge databasen er tom, og krever koden fra loggen.
  let setupCode = get('SELECT 1 AS x FROM users LIMIT 1') ? '' : crypto.randomBytes(12).toString('hex').match(/.{6}/g).join('-');

  const findRoute = routeKey ? createRoute({ key: routeKey, fetchImpl, now }) : null;
  async function route(req, res) {
    const f = await readForm(req), json = (status, data) => send(res, status, JSON.stringify(data), 'application/json; charset=utf-8');
    if (!findRoute) return json(503, { feil: 'Automatisk henting er ikke slått på.' });
    try { return json(200, await findRoute(Object.fromEntries(f))); } catch (e) {
      if (!e.visible) throw e;
      return json(e.status, { feil: e.message });
    }
  }

  const tolls = createTolls({ fetchImpl, now });
  async function sendTolls(res) {
    const r = await tolls();
    send(res, r ? 200 : 503, JSON.stringify(r || { feil: 'Får ikke hentet bompriser fra Statens vegvesen nå. Fyll inn bom selv, eller prøv igjen om litt.' }), 'application/json; charset=utf-8');
  }

  // Lagrede satser gjelder foran startsatsene fra Railway.
  const parseRate = (k, v) => {
    const s = String(v ?? '').trim().replace(',', '.'), n = Number(s);
    return s && n >= 0 && n <= RATES[k][1] ? n : null;
  };
  const getRates = () => Object.fromEntries(Object.keys(RATES).map(k =>
    [k, get('SELECT value FROM rates WHERE name = ?', k)?.value ?? parseRate(k, startRates[k]) ?? 0]));
  async function saveRates(req, res, me, type) {
    const f = await readForm(req), next = PRICING[type].map(k => [k, parseRate(k, f.get(k))]);
    const bad = next.find(([, v]) => v === null);
    if (bad) return send(res, 400, pricePage(me, getRates(), type, !!findRoute, `«${RATES[bad[0]][0]}» må være et tall fra 0 til ${nok(RATES[bad[0]][1])}.`));
    for (const [k, v] of next) run('INSERT INTO rates (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value', k, v);
    send(res, 200, pricePage(me, getRates(), type, !!findRoute, '', 'Satsene er lagret.'));
  }

  const listHms = () => all('SELECT id, name, saved FROM timesheets WHERE folder = ? ORDER BY name COLLATE NOCASE', HMS);
  const listFiles = () => all('SELECT id, folder, name, saved FROM timesheets WHERE folder <> ? ORDER BY folder COLLATE NOCASE, folder, name COLLATE NOCASE', HMS);
  const sendJson = (res, status, d) => send(res, status, JSON.stringify(d), 'application/json; charset=utf-8');
  const header = (req, k) => { try { return decodeURIComponent(req.headers[k] || '').normalize('NFC').trim(); } catch { return ''; } };
  const denied = (res, me) => send(res, 403, html('Ingen tilgang', `${topBar(me)}<main class="page"><h1>Bare administrator har tilgang hit</h1></main>`));
  function download(res, file) {
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`);
    send(res, 200, Buffer.from(file.data), 'application/octet-stream');
  }
  async function saveFile(req, res, fixed) {
    const data = await readBody(req, MAX_FILE), json = (status, d) => sendJson(res, status, d);
    const folder = fixed || header(req, 'x-mappe'), name = header(req, 'x-navn'), bad = s => !s || s.length > 200 || /[\x00-\x1f\\]/.test(s);
    if (bad(folder) || bad(name) || name.includes('/') || !FILTYPER.test(name)) return json(400, { feil: 'Filnavnet eller filtypen kan ikke brukes.' });
    if (!fixed && folder === HMS) return json(400, { feil: 'Mappen HMS leses av alle. Legg inn filene under HMS på startsiden.' });
    if (!data.length) return json(400, { feil: 'Filen er tom.' });
    const others = get('SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM timesheets WHERE NOT (folder = ? AND name = ?)', folder, name).n;
    if (others + data.length > MAX_FILES_TOTAL) return json(413, { feil: 'Det er ikke plass til flere filer. Slett noen gamle først.' });
    run('INSERT INTO timesheets (folder, name, saved, data) VALUES (?, ?, ?, ?) ON CONFLICT (folder, name) DO UPDATE SET saved = excluded.saved, data = excluded.data', folder, name, now(), data);
    json(200, { ok: true });
  }
  async function hms(req, res, me, url, post) {
    const id = url.match(/^\/hms\/fil\/(\d{1,15})$/)?.[1], file = !post && id && get('SELECT name, data FROM timesheets WHERE id = ? AND folder = ?', Number(id), HMS);
    if (file) return download(res, file);
    if (post && me.role !== 'admin') return denied(res, me);
    if (post && url === '/hms/fil') return saveFile(req, res, HMS);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if (post && url === '/hms/slett') {
      const n = run('DELETE FROM timesheets WHERE id = ? AND folder = ?', Number((await readForm(req)).get('id')) || 0, HMS).changes;
      return send(res, n ? 200 : 404, hmsPage(me, listHms(), n ? { ok: 'Dokumentet er slettet.' } : { error: 'Fant ikke dokumentet.' }));
    }
    if (url === '/hms' && !post) return send(res, 200, hmsPage(me, listHms()));
    send(res, 404, hmsPage(me, listHms(), { error: 'Fant ikke dokumentet.' }));
  }
  async function timesheets(req, res, me, url, post) {
    if (me.role !== 'admin') return denied(res, me);
    if (post && url === '/timelister/fil') return saveFile(req, res);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if (post && url === '/timelister/slett') {
      const f = await readForm(req);
      const n = f.has('id') ? run('DELETE FROM timesheets WHERE id = ? AND folder <> ?', Number(f.get('id')) || 0, HMS).changes : run('DELETE FROM timesheets WHERE folder = ? AND folder <> ?', f.get('mappe') || '', HMS).changes;
      return send(res, n ? 200 : 404, timesheetPage(me, listFiles(), n ? { ok: `${n} ${n === 1 ? 'fil' : 'filer'} er slettet.` } : { error: 'Fant ikke filen.' }));
    }
    const id = url.match(/^\/timelister\/fil\/(\d{1,15})$/)?.[1], file = !post && id && get('SELECT name, data FROM timesheets WHERE id = ? AND folder <> ?', Number(id), HMS);
    if (file) return download(res, file);
    if (url === '/timelister' && !post) return send(res, 200, timesheetPage(me, listFiles()));
    send(res, 404, timesheetPage(me, listFiles(), { error: 'Fant ikke filen.' }));
  }

  // DDD-filer: mappen leses ut av selve filen, aldri av filnavnet.
  const listDdd = () => all('SELECT id, kind, folder, name, saved FROM ddd_files ORDER BY folder COLLATE NOCASE, folder, name COLLATE NOCASE, id');
  async function saveDdd(req, res) {
    const data = await readBody(req, MAX_FILE), name = header(req, 'x-navn'), json = (status, d) => sendJson(res, status, d);
    if (!name || name.length > 200 || /[\x00-\x1f\\/]/.test(name) || !DDDTYPER.test(name)) return json(400, { feil: 'Filnavnet eller filtypen kan ikke brukes.' });
    let parsed;
    try { parsed = DDD.parse(new Uint8Array(data)); } catch { return json(400, { feil: 'Filen kunne ikke leses. Den kan være skadet, eller ikke være en DDD-fil.' }); }
    const folder = Mapper.folderFor(parsed), hash = sha(data);
    if (!folder) return json(400, { feil: 'Filen mangler navn på fører eller registreringsnummer.' });
    const old = get('SELECT folder FROM ddd_files WHERE hash = ?', hash);
    if (old) return json(200, { mappe: old.folder, ny: false });
    if (get('SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM ddd_files').n + data.length > MAX_FILES_TOTAL) return json(413, { feil: 'Det er ikke plass til flere filer. Slett noen gamle først.' });
    run('INSERT INTO ddd_files (kind, folder, name, saved, hash, data) VALUES (?, ?, ?, ?, ?, ?)', parsed.kind, folder, name, now(), hash, data);
    json(200, { mappe: folder, ny: true });
  }
  // En godkjent PC har bare lov til å legge inn filer. Kontoen som godkjente den, må fortsatt være administrator.
  async function fromDevice(req, res, post) {
    const key = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization)?.[1];
    const d = key && get("SELECT d.id FROM devices d JOIN users u ON u.id = d.user_id WHERE d.hash = ? AND u.role = 'admin' AND u.blocked = 0", sha(key));
    if (!d) return sendJson(res, 401, { feil: 'PC-en er ikke koblet til portalen.' });
    run('UPDATE devices SET used = ? WHERE id = ?', now(), d.id);
    return post ? saveDdd(req, res) : sendJson(res, 200, { ok: true });
  }
  async function dddFiles(req, res, me, url, post) {
    if (me.role !== 'admin') return denied(res, me);
    const show = (status, msg) => send(res, status, dddPage(me, listDdd(), all('SELECT id, created, used FROM devices ORDER BY id'), msg));
    if (post && url === '/ddd/fil') return saveDdd(req, res);
    const id = Number(url.match(/^\/ddd\/(?:fil|sjekk)\/(\d{1,15})$/)?.[1]) || 0;
    const file = !post && id && get('SELECT kind, folder, name, data FROM ddd_files WHERE id = ?', id);
    if (file && url.startsWith('/ddd/fil/')) return download(res, file);
    if (file) return sendProgram(res, me, all('SELECT name, data FROM ddd_files WHERE kind = ? AND folder = ? ORDER BY name, id', file.kind, file.folder));
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if (post && url === '/ddd/slett') {
      const f = await readForm(req);
      const n = f.has('id') ? run('DELETE FROM ddd_files WHERE id = ?', Number(f.get('id')) || 0).changes : run('DELETE FROM ddd_files WHERE folder = ?', f.get('mappe') || '').changes;
      return show(n ? 200 : 404, n ? { ok: `${count(n)} er slettet.` } : { error: 'Fant ikke filen.' });
    }
    const hash = CONNECT.exec(url)?.[1];
    if (hash && !post) return send(res, 200, connectPage(me, hash));
    if (hash) {
      run('INSERT INTO devices (hash, user_id, created) VALUES (?, ?, ?) ON CONFLICT (hash) DO NOTHING', hash, me.id, now());
      return show(200, { ok: 'PC-en er koblet til. Gå tilbake til vinduet «Sorter DDD-filer». Filene sendes nå av seg selv.' });
    }
    if (post && url === '/ddd/koble-fra') {
      const n = run('DELETE FROM devices WHERE id = ?', Number((await readForm(req)).get('id')) || 0).changes;
      return show(n ? 200 : 404, n ? { ok: 'PC-en er koblet fra.' } : { error: 'Fant ikke PC-en.' });
    }
    if (url === '/ddd/mapper' && !post) return show(200);
    show(404, { error: 'Fant ikke filen.' });
  }
  function sendProgram(res, me, files) {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'"); // programmet har sin egen, strengere regel i siden
    const stored = files ? `<script type="application/json" id="lagret">${JSON.stringify(files.map(f => ({ navn: f.name, data: Buffer.from(f.data).toString('base64') }))).replace(/</g, '\\u003c')}</script>` : '';
    send(res, 200, program.replace('<body>', () => '<body>' + bar(me) + stored));
  }

  const amounts = (table, id) => Object.fromEntries(all(`SELECT month, amount FROM ${table} WHERE truck_id = ?`, id).map(x => [x.month, x.amount]));
  const reported = (id, kind) => Object.fromEntries(all('SELECT month, SUM(nok) AS nok FROM fuel_posts WHERE truck_id = ? AND kind = ? AND batch IS NOT NULL GROUP BY month', id, kind).map(x => [x.month, Math.round(x.nok * 100) / 100]));
  const withMonths = t => { const data = JSON.parse(t.data); return { ...t, data, calc: kost.regnKalkyle(data), months: all('SELECT * FROM truck_months WHERE truck_id = ? ORDER BY month DESC', t.id), income: amounts('truck_income', t.id), diesel: amounts('truck_diesel', t.id),
    fuel: reported(t.id, 'drivstoff'), toll: reported(t.id, 'vei') }; };
  // Lagrer et beløp for en bil i en måned. Tomt felt (undefined) fjerner beløpet.
  const saveAmount = (table, id, month, amount) => amount === undefined ? run(`DELETE FROM ${table} WHERE truck_id = ? AND month = ?`, id, month)
    : run(`INSERT INTO ${table} (truck_id, month, amount) VALUES (?, ?, ?) ON CONFLICT (truck_id, month) DO UPDATE SET amount = excluded.amount`, id, month, amount);
  const savedRate = name => get('SELECT value FROM rates WHERE name = ?', name)?.value || 0;
  const thisMonth = () => new Date(now()).toISOString().slice(0, 7);
  // Leser tallfeltene i et skjema. bad er navnet på det første feltet som ikke er et gyldig tall.
  const readNumbers = (f, fields) => { const v = Object.fromEntries(Object.keys(fields).map(k => [k, kost.lesTall(f.get(k))])); return { v, bad: fields[Object.keys(fields).find(k => v[k] === null)] }; };
  // Alt eller ingenting: feiler ett steg, blir ingen av beløpene endret.
  function together(work) { db.exec('BEGIN IMMEDIATE'); try { work(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } }
  // Legger et beløp til det som alt står som innkjørt. Null igjen fjerner beløpet.
  function addIncome(id, month, amount) {
    const next = Math.round(((get('SELECT amount FROM truck_income WHERE truck_id = ? AND month = ?', id, month)?.amount || 0) + amount) * 100) / 100;
    saveAmount('truck_income', id, month, next > 0 ? next : undefined);
  }
  // Legger en avregning til godkjenning, enten den er lastet opp eller hentet fra e-posten.
  async function storeSettlement(data, name) {
    const stop = (status, message) => { throw Object.assign(new Error(message), { status, fil: true }); };
    if (!/^[^\x00-\x1f\\/]{1,196}\.pdf$/i.test(name)) stop(400, 'Filen må være en PDF.');
    let a;
    try { a = await lesTrygt(data); } catch (e) { if (!e.visible) throw e; stop(400, e.message); }
    if (get('SELECT 1 AS x FROM settlements WHERE nr = ?', a.nr)) stop(409, `Avregning ${a.nr} ligger her fra før.`);
    if (get('SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM settlements').n + data.length > MAX_FILES_TOTAL) stop(413, 'Det er ikke plass til flere filer.');
    together(() => {
      const id = run('INSERT INTO settlements (nr, month, total, name, data) VALUES (?, ?, ?, ?, ?)', a.nr, a.maned, a.total, name, data).lastInsertRowid;
      for (const l of [...a.biler, ...(a.uten ? [{ reg: '', belop: a.uten }] : [])]) run('INSERT INTO settlement_lines (settlement_id, reg, amount) VALUES (?, ?, ?)', id, l.reg, l.belop);
    });
    return a.nr;
  }
  async function saveSettlement(req, res) {
    const data = await readBody(req, MAX_FILE);
    try { sendJson(res, 200, { ok: true, nr: await storeSettlement(data, header(req, 'x-navn')) }); } catch (e) { if (!e.fil) throw e; sendJson(res, e.status, { feil: e.message }); }
  }
  const box = () => get('SELECT * FROM mailbox WHERE id = 1');
  const mail = createMail({ fetchImpl, now, maks: MAX_FILE, lagre: storeSettlement, store: {
    les: box,
    skriv: o => { run('INSERT INTO mailbox (id) VALUES (1) ON CONFLICT (id) DO NOTHING'); for (const k of ['client', 'tenant', 'refresh', 'since', 'checked', 'error']) if (k in o) run(`UPDATE mailbox SET ${k} = ? WHERE id = 1`, o[k]); },
    nyNokkel: (next, old) => run('UPDATE mailbox SET refresh = ? WHERE refresh = ?', next, old), // er det koblet fra imens, blir det slik
    sett: id => !!get('SELECT 1 AS x FROM mail_seen WHERE id = ?', id),
    husk: (id, error) => run('INSERT INTO mail_seen (id, seen, error) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING', id, now(), error) } });
  // Prisskjemaet på nettsiden. Åpent for alle, men bare fra nettsiden, og meldingen går alltid til
  // post-adressen på eierens domene, sendt med Resend. Ingenting lagres.
  const askIp = limiter(5, now), askAll = limiter(40, now);
  async function priceRequest(req, res) {
    const origin = req.headers.origin || '';
    if (!/^https?:\/\/(www\.)?aktransport\.no$/.test(origin)) return sendJson(res, 403, { feil: 'Skjemaet kan bare brukes på nettsiden.' });
    res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
    const f = await readForm(req), ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
    const one = (key, max) => (f.get(key) || '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
    if (one('nettside', 10)) return sendJson(res, 200, { ok: true }); // feltet er skjult, så bare roboter fyller det ut
    const from = one('fra', 100), to = one('til', 100), goods = (f.get('gods') || '').replace(/[^\P{Cc}\n]/gu, '').trim().slice(0, 800), name = one('navn', 100), contact = one('kontakt', 120);
    const email = validEmail(contact) ? contact : '';
    if (!from || !to || !goods || !name) return sendJson(res, 400, { feil: 'Fyll ut alle feltene som ikke er valgfrie.' });
    if (!email && contact.replace(/\D/g, '').length < 8) return sendJson(res, 400, { feil: 'Skriv et telefonnummer eller en e-postadresse vi kan svare på.' });
    if (askIp.blocked(ip) || askAll.blocked('alle')) return sendJson(res, 429, { feil: 'Det er sendt mange forespørsler nå.' });
    askIp.hit(ip); askAll.hit('alle');
    const lines = [['Gjelder', one('type', 40)], ['Hentes', from], ['Leveres', to], ['Når', one('naar', 60)], ['Gods', goods], ['Navn', name], ['Kontakt', contact]].filter(x => x[1]).map(x => x.join(': '));
    try {
      if (!resend.key) throw new Error('RESEND_NOKKEL mangler.');
      const r = await (fetchImpl || fetch)('https://api.resend.com/emails', { method: 'POST', signal: AbortSignal.timeout(20_000), headers: { Authorization: 'Bearer ' + resend.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: resend.from || 'AK Transport <onboarding@resend.dev>', to: 'post@' + owner.split('@')[1], subject: `Prisforespørsel fra nettsiden: ${from} – ${to}`, text: `Ny prisforespørsel fra nettsiden.\n\n${lines.join('\n')}\n`, ...(email && { reply_to: email }) }) });
      if (!r.ok) throw new Error('Resend svarte ' + r.status);
    } catch (e) {
      console.error('Prisforespørsel ble ikke sendt:', e.message);
      return sendJson(res, 503, { feil: 'Meldingen ble ikke sendt.' });
    }
    sendJson(res, 200, { ok: true });
  }
  // Knappene for automatisk henting. Gir meldingen som vises på siden.
  async function mailAction(what, f, back) {
    const fetched = r => r.error ? { error: r.error } : { ok: r.nye ? `${r.nye} ${r.nye === 1 ? 'ny avregning' : 'nye avregninger'} er hentet og venter på godkjenning.` : 'Ingen nye avregninger i e-posten.' };
    try {
      if (what === 'koble') { mail.koble((f.get('client') || '').trim(), (f.get('tenant') || '').trim(), back); return {}; }
      if (what === 'svar') { await mail.godkjent(f); await mail.sjekk(); return {}; }
    } catch (e) { if (!e.visible) throw e; return { error: e.message }; }
    if (what === 'hent') return fetched(await mail.sjekk());
    if (what === 'avbryt') { mail.avbryt(); return {}; }
    if (what === 'fra') { run('UPDATE mailbox SET refresh = NULL, error = NULL'); return { ok: 'E-posten er koblet fra. Tilgangen kan også fjernes hos Microsoft.' }; }
    run("UPDATE mail_seen SET error = ''"); return {};
  }
  async function settlements(req, res, me, url, post) {
    if (post && url === '/regnskap/avregning/fil') return saveSettlement(req, res);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    const trucks = all('SELECT * FROM trucks ORDER BY reg').map(withMonths), COLS = 'SELECT id, nr, month, total, name, approved FROM settlements';
    // Beløp på et tidligere registreringsnummer hører til bilen slik den heter nå.
    const lines = id => {
      const current = new Map(trucks.filter(t => t.former).map(t => [regKey(t.former), regKey(t.reg)])), sum = new Map();
      for (const l of all('SELECT reg, amount FROM settlement_lines WHERE settlement_id = ? ORDER BY reg', id)) {
        const reg = current.get(l.reg) ?? l.reg, x = sum.get(reg) || { reg, amount: 0, was: '' };
        sum.set(reg, { reg, amount: Math.round((x.amount + l.amount) * 100) / 100, was: reg === l.reg ? x.was : l.reg });
      }
      return [...sum.values()];
    };
    const show = (status, msg) => {
      const list = all(`${COLS} ORDER BY month DESC, nr DESC`).map(s => { const posts = all('SELECT t.reg, p.amount FROM settlement_posts p JOIN trucks t ON t.id = p.truck_id WHERE p.settlement_id = ? ORDER BY t.reg', s.id);
        return { ...s, lines: lines(s.id), posts, left: Math.round((s.total - posts.reduce((n, p) => n + p.amount, 0)) * 100) / 100 }; });
      send(res, status, settlementPage(me, list.filter(s => !s.approved), list.filter(s => s.approved), all('SELECT * FROM trucks ORDER BY reg').map(withMonths), { box: box(), login: mail.venter(), failed: all("SELECT error FROM mail_seen WHERE error <> '' ORDER BY seen DESC") }, msg));
    };
    if (url === '/regnskap/avregning' && !post) return show(200);
    const mailWhat = post && url.match(/^\/regnskap\/avregning\/epost\/(koble|avbryt|hent|fra|skjul)$/)?.[1], back = '/regnskap/avregning/epost/svar';
    if (mailWhat) { const msg = await mailAction(mailWhat, await readForm(req), `https://${req.headers.host}${back}`); return show(msg.error ? 400 : 200, msg); }
    // Tilbake fra Microsoft. Sender videre, så koden ikke blir stående i adressen.
    if (url === back && !post) { const msg = await mailAction('svar', new URLSearchParams(req.url.split('?')[1] || '')); return msg.error ? show(400, msg) : go(res, '/regnskap/avregning'); }
    const [, id, what] = url.match(/^\/regnskap\/avregning\/(\d{1,15})\/(fil|godkjenn|angre|fjern)$/) || [], s = id && get(`${COLS} WHERE id = ?`, Number(id));
    if (!s || post === (what === 'fil')) return show(404, { error: 'Fant ikke avregningen.' });
    if (what === 'fil') return download(res, { name: s.name, data: get('SELECT data FROM settlements WHERE id = ?', s.id).data });
    const f = await readForm(req), state = get(`${COLS} WHERE id = ?`, s.id)?.approved;
    if (what === 'fjern') { if (state) return show(409, { error: 'Trykk Angre først.' }); run('DELETE FROM settlements WHERE id = ?', s.id); return show(200, { ok: `Avregning ${s.nr} er fjernet.` }); }
    if (what === 'angre') {
      if (!state) return show(409, { error: 'Avregningen er ikke lagt inn.' });
      together(() => {
        for (const p of all('SELECT truck_id, added FROM settlement_posts WHERE settlement_id = ?', s.id)) addIncome(p.truck_id, s.month, -p.added);
        run('DELETE FROM settlement_posts WHERE settlement_id = ?', s.id); run('UPDATE settlements SET approved = 0 WHERE id = ?', s.id);
      });
      return show(200, { ok: `Avregning ${s.nr} er trukket fra igjen og venter på godkjenning.` });
    }
    if (state) return show(409, { error: `Avregning ${s.nr} er lagt inn fra før.` });
    // amount er det avregningen sier, added er det som faktisk endres. De er ulike når beløpet er ført for hånd fra før.
    const sums = new Map(), add = (t, amount, added = amount) => { const x = sums.get(t.id) || { amount: 0, added: 0 }; sums.set(t.id, { amount: x.amount + amount, added: x.added + added }); };
    for (const l of lines(s.id)) {
      if (l.reg) { const t = trucks.find(x => regKey(x.reg) === l.reg); if (!t) continue;
        const before = t.income[s.month] || 0, choice = f.get('valg-' + l.reg);
        if (!before) add(t, l.amount);
        else if (before === l.amount) add(t, l.amount, 0);
        else if (choice === 'erstatt') add(t, l.amount, l.amount - before);
        else if (choice === 'legg') add(t, l.amount);
        else if (choice !== 'behold') return show(400, { error: `${t.reg} har et annet beløp i ${monthName(s.month).toLowerCase()} fra før. Velg hva som skal gjelde.` });
        continue; }
      const to = f.get('uten'), one = trucks.find(t => String(t.id) === to);
      if (to === 'del') {
        // Bare biler som kjørte den måneden. Et beløp på en bil som sto, ville gitt den utgifter for en hel måned.
        const drove = trucks.filter(t => t.income[s.month] || lines(s.id).some(x => x.reg && x.reg === regKey(t.reg)));
        if (!drove.length) return show(400, { error: `Ingen biler har innkjørt i ${monthName(s.month).toLowerCase()} ennå. Legg inn det først, eller velg en bil.` });
        del(l.amount, drove.length).forEach((n, i) => add(drove[i], n));
      }
      else if (one) add(one, l.amount);
      else if (to !== 'nei') return show(400, { error: `Velg hvor beløpet uten bil i avregning ${s.nr} skal.` });
    }
    together(() => {
      for (const [truck, x] of sums) { addIncome(truck, s.month, x.added); run('INSERT INTO settlement_posts (settlement_id, truck_id, amount, added) VALUES (?, ?, ?, ?)', s.id, truck, x.amount, x.added); }
      run('UPDATE settlements SET approved = 1 WHERE id = ?', s.id);
    });
    show(200, { ok: `Avregning ${s.nr} er lagt inn på ${sums.size} ${sums.size === 1 ? 'bil' : 'biler'}.` });
  }

  async function fuel(req, res, me, url, post) {
    if (post && url === '/regnskap/drivstoff/fil') {
      const data = await readBody(req, MAX_FILE);
      let r;
      try { r = lesFyllinger(data); } catch (e) { if (!e.visible) throw e; return sendJson(res, 400, { feil: e.message }); }
      let nye = 0;
      together(() => { for (const x of r.fyllinger) nye += Number(run('INSERT INTO fuel_posts (key, invoice, card, reg, day, month, product, place, liters, amount, gross, currency, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING',
        x.nokkel, x.faktura, x.kort, x.reg, x.dag, x.dag.slice(0, 7), x.vare, x.sted, x.liter, x.netto, x.brutto, x.valuta, x.type).changes); });
      return sendJson(res, 200, { ok: true, nye, kjente: r.fyllinger.length - nye, andre: r.andre });
    }
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    const trucks = all('SELECT * FROM trucks ORDER BY reg').map(withMonths), byReg = new Map(trucks.flatMap(t => [[regKey(t.reg), t], ...(t.former ? [[regKey(t.former), t]] : [])]));
    const cards = new Map(all('SELECT card, truck_id FROM fuel_cards').map(c => [c.card, trucks.find(t => t.id === c.truck_id)]));
    // Kort uten bilnummer hører til bilen kortet ellers er brukt på.
    for (const c of all("SELECT card, reg FROM fuel_posts WHERE card <> '' AND reg <> '' ORDER BY day")) if (byReg.has(c.reg)) cards.set(c.card, byReg.get(c.reg));
    const typed = (t, month) => t.months.find(m => m.month === month)?.diesel ?? t.diesel[month] ?? 0;
    const pending = () => {
      const groups = new Map();
      for (const x of all('SELECT * FROM fuel_posts WHERE batch IS NULL ORDER BY day, id')) {
        const truck = (x.reg ? byReg.get(x.reg) : undefined) || (x.reg ? undefined : cards.get(x.card)), field = truck ? `bil-${truck.id}` : `ny-${x.reg || x.card || 'uten'}`;
        const g = groups.get(field) || { field, truck, label: x.reg || (x.card ? `Kort ${x.card}` : 'Uten bil og kort'), fills: [], former: new Set() };
        if (truck && x.reg && x.reg !== regKey(truck.reg)) g.former.add(x.reg);
        g.fills.push(x); groups.set(field, g);
      }
      const list = [...groups.values()].map(g => ({ ...g, was: [...g.former].join(', '), before: g.truck ? [...new Set(g.fills.filter(isFuel).map(x => x.month))].reduce((n, m) => n + typed(g.truck, m), 0) : 0 })).sort((a, b) => !a.truck - !b.truck || (a.truck?.reg || a.label).localeCompare(b.truck?.reg || b.label));
      const foreign = all("SELECT p.invoice, p.currency, (SELECT SUM(gross) FROM fuel_posts q WHERE q.invoice = p.invoice) AS gross, i.nok FROM fuel_posts p LEFT JOIN fuel_invoices i ON i.nr = p.invoice WHERE p.batch IS NULL AND p.currency <> 'NOK' GROUP BY p.invoice ORDER BY p.invoice");
      return { groups: list, foreign };
    };
    const when = n => new Intl.DateTimeFormat('nb-NO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Oslo' }).format(n);
    const show = (status, msg) => send(res, status, fuelPage(me, { ...pending(), trucks, batches: all('SELECT id, created FROM fuel_batches ORDER BY id DESC').map(b => ({ id: b.id, when: when(b.created),
      posts: all('SELECT t.reg, SUM(p.nok) AS nok, SUM(CASE WHEN p.kind = \'vei\' THEN p.nok ELSE 0 END) AS toll FROM fuel_posts p JOIN trucks t ON t.id = p.truck_id WHERE p.batch = ? GROUP BY t.id ORDER BY t.reg', b.id), skipped: get('SELECT COUNT(*) AS n FROM fuel_posts WHERE batch = ? AND truck_id IS NULL', b.id).n })) }, msg));
    if (url === '/regnskap/drivstoff' && !post) { const n = Number(new URLSearchParams(req.url.split('?')[1] || '').get('lest')) || 0, left = get('SELECT COUNT(*) AS n FROM fuel_posts WHERE batch IS NULL').n;
      return show(200, { ok: n ? `${n === 1 ? '1 fil' : `${n} filer`} er lest. ${left ? `${left} ${left === 1 ? 'fylling' : 'fyllinger'} venter på godkjenning.` : 'Alle fyllingene var lagt inn fra før.'}` : '' }); }
    if (!post) return show(404, { error: 'Fant ikke siden.' });
    const f = await readForm(req);
    if (url === '/regnskap/drivstoff/fjern') { const n = run('DELETE FROM fuel_posts WHERE batch IS NULL').changes; return show(200, { ok: `${n} ${n === 1 ? 'fylling' : 'fyllinger'} er fjernet.` }); }
    if (url === '/regnskap/drivstoff/angre') {
      const b = get('SELECT * FROM fuel_batches WHERE id = ?', Number(f.get('id')) || 0);
      if (!b) return show(404, { error: 'Fant ikke innleggingen.' });
      together(() => {
        run('UPDATE fuel_posts SET batch = NULL, truck_id = NULL, nok = NULL WHERE batch = ?', b.id);
        // Det som ble byttet ut, kommer tilbake, med mindre du har skrevet noe nytt der.
        for (const x of JSON.parse(b.replaced)) {
          if (x.booked) run('UPDATE truck_months SET diesel = ? WHERE truck_id = ? AND month = ? AND diesel = 0', x.amount, x.truck, x.month);
          else if (get('SELECT 1 AS x FROM trucks WHERE id = ?', x.truck) && !get('SELECT 1 AS x FROM truck_diesel WHERE truck_id = ? AND month = ?', x.truck, x.month)) saveAmount('truck_diesel', x.truck, x.month, x.amount);
        }
        run('DELETE FROM fuel_batches WHERE id = ?', b.id);
      });
      return show(200, { ok: 'Fyllingene er trukket fra igjen og venter på godkjenning.' });
    }
    if (url !== '/regnskap/drivstoff/godkjenn') return show(404, { error: 'Fant ikke siden.' });
    const { groups, foreign } = pending(), stop = error => show(400, { error, form: f });
    if (!groups.length) return show(409, { error: 'Ingen fyllinger venter på godkjenning.' });
    const plan = [];
    for (const g of groups) {
      const choice = f.get(g.field), to = g.truck || trucks.find(t => String(t.id) === choice);
      if (choice !== 'nei' && !(g.truck ? ['legg', 'bytt'].includes(choice) : to)) return stop(`Velg hva som skal gjøres med ${g.truck ? g.truck.reg : g.label}.`);
      plan.push({ ...g, to: choice === 'nei' ? null : to, swap: choice === 'bytt' });
    }
    const factor = new Map(), paid = new Map(), used = new Set(plan.filter(p => p.to).flatMap(p => p.fills.map(x => x.invoice)));
    for (const x of foreign) {
      const n = kost.lesTall(f.get('nok-' + x.invoice)), k = n / x.gross;
      if (!n && !used.has(x.invoice)) continue;
      if (!n || !(k > 0.02 && k < 50)) return stop(`Skriv beløpet til betaling i NOK for faktura ${x.invoice}.`);
      factor.set(x.invoice, k); paid.set(x.invoice, n);
    }
    together(() => {
      const replaced = [], batch = run('INSERT INTO fuel_batches (created) VALUES (?)', now()).lastInsertRowid;
      for (const [nr, n] of paid) run('INSERT INTO fuel_invoices (nr, nok) VALUES (?, ?) ON CONFLICT (nr) DO UPDATE SET nok = excluded.nok', nr, n);
      for (const p of plan) {
        for (const x of p.fills) run('UPDATE fuel_posts SET batch = ?, truck_id = ?, nok = ? WHERE id = ?', batch, p.to?.id ?? null, p.to ? Math.round(x.amount * (factor.get(x.invoice) ?? 1) * 100) / 100 : null, x.id);
        if (p.to && !p.truck) for (const card of new Set(p.fills.filter(x => !x.reg && x.card).map(x => x.card))) run('INSERT INTO fuel_cards (card, truck_id) VALUES (?, ?) ON CONFLICT (card) DO UPDATE SET truck_id = excluded.truck_id', card, p.to.id);
        if (p.swap) for (const month of new Set(p.fills.filter(isFuel).map(x => x.month))) {
          const booked = p.to.months.find(m => m.month === month), amount = booked ? booked.diesel : p.to.diesel[month];
          if (!amount) continue;
          replaced.push({ truck: p.to.id, month, amount, booked: !!booked });
          if (booked) run('UPDATE truck_months SET diesel = 0 WHERE truck_id = ? AND month = ?', p.to.id, month); else saveAmount('truck_diesel', p.to.id, month, undefined);
        }
      }
      run('UPDATE fuel_batches SET replaced = ? WHERE id = ?', JSON.stringify(replaced), batch);
    });
    const added = plan.filter(p => p.to).flatMap(p => p.fills), n = added.length;
    show(200, { ok: `${n} ${lineWord(added)} er lagt inn på bilene.` });
  }
  async function ledger(req, res, me, url, post) {
    if (me.role !== 'admin') return denied(res, me);
    if (url === '/regnskap/avregning' || url.startsWith('/regnskap/avregning/')) return settlements(req, res, me, url, post);
    if (url === '/regnskap/drivstoff' || url.startsWith('/regnskap/drivstoff/')) return fuel(req, res, me, url, post);
    const common = savedRate('lastebilkost'), year = savedRate('lastebilaar'), query = new URLSearchParams(req.url.split('?')[1] || '');
    const pickYear = s => /^20\d\d$/.test(s || '') ? Number(s) : null, aar = pickYear(query.get('aar')) || Number(thisMonth().slice(0, 4)), first = Number([thisMonth(), get('SELECT MIN(month) AS m FROM truck_income').m || thisMonth()].sort()[0].slice(0, 4));
    // Lønnen gjelder fra året den er ført og fremover, til et senere år har sin egen.
    const officePay = y => get('SELECT pay, social FROM office_pay WHERE year <= ? ORDER BY year DESC LIMIT 1', y) || null, officeYearly = y => get('SELECT honorar, revisjon, innleid, andre FROM office_yearly WHERE year = ?', y) || null;
    const list = (status, error) => send(res, status, ledgerListPage(me, all('SELECT * FROM trucks ORDER BY reg').map(withMonths), aar, common, year, error, get('SELECT COUNT(*) AS n FROM settlements WHERE approved = 0').n, first, officePay(aar), officeYearly(aar)));
    if (url === '/regnskap' && !post) return list(200);
    if (url === '/regnskap/samlet' || (url === '/regnskap/samlet/aarlig' && post)) {
      const show = (status, y, opts) => send(res, status, summaryPage(me, summary(all('SELECT * FROM trucks ORDER BY reg').map(withMonths), y, common, year, officePay(y), officeYearly(y)), y, first, officePay(y), officeYearly(y), opts));
      if (!post) return show(200, aar, { saved: query.get('lagret') === '1' });
      const f = await readForm(req), y = pickYear(f.get('aar')), pay = kost.lesTall(f.get('pay')), social = kost.lesTall(f.get('social'));
      if (!y) return list(400, 'Velg et gyldig år.');
      if (url === '/regnskap/samlet/aarlig') {
        const honorar = kost.lesTall(f.get('honorar')), revisjon = kost.lesTall(f.get('revisjon')), innleid = kost.lesTall(f.get('innleid')), andre = kost.lesTall(f.get('andre'));
        if (honorar === null || revisjon === null || innleid === null || andre === null) return show(400, y, { error: `${honorar === null ? 'Regnskapshonoraret' : revisjon === null ? 'Revisjonen' : innleid === null ? 'Innleid arbeidskraft' : 'Andre utgifter'} må være et tall fra 0 og oppover.`, yearForm: f });
        run('INSERT INTO office_yearly (year, honorar, revisjon, innleid, andre) VALUES (?, ?, ?, ?, ?) ON CONFLICT (year) DO UPDATE SET honorar = excluded.honorar, revisjon = excluded.revisjon, innleid = excluded.innleid, andre = excluded.andre', y, honorar, revisjon, innleid, andre);
        return go(res, `/regnskap/samlet?aar=${y}&lagret=1`);
      }
      if (pay === null || social === null || social > 100) return show(400, y, { error: pay === null ? 'Lønnen må være et tall fra 0 og oppover.' : 'Sosiale utgifter må være et tall fra 0 til 100.', form: f });
      run('INSERT INTO office_pay (year, pay, social) VALUES (?, ?, ?) ON CONFLICT (year) DO UPDATE SET pay = excluded.pay, social = excluded.social', y, pay, social);
      return go(res, `/regnskap/samlet?aar=${y}&lagret=1`);
    }
    const [, id] = url.match(/^\/regnskap\/(\d{1,15})$/) || [], raw = id && get('SELECT * FROM trucks WHERE id = ?', Number(id));
    if (!raw) return list(404, 'Fant ikke lastebilen.');
    const t = { ...withMonths(raw), first, fills: all('SELECT day, place, product, liters, nok, kind FROM fuel_posts WHERE truck_id = ? AND batch IS NOT NULL AND month LIKE ? ORDER BY day, id', raw.id, `${aar}-%`), settled: all('SELECT s.id, s.name, s.month, p.amount FROM settlement_posts p JOIN settlements s ON s.id = p.settlement_id WHERE p.truck_id = ? AND s.month LIKE ? ORDER BY s.month, s.nr', raw.id, `${aar}-%`) };
    if (!post) return send(res, 200, ledgerPage(me, t, aar, common, year, { saved: query.get('lagret') === '1' }));
    const f = await readForm(req), chosen = pickYear(f.get('aar'));
    if (!chosen) return list(400, 'Velg et gyldig år.');
    const changes = MONTHS.flatMap(mm => [['inn', 'truck_income', 'Innkjørt'], ['diesel', 'truck_diesel', 'Drivstoff']].filter(([k]) => f.has(`${k}-${mm}`)).map(([k, table, label]) => {
      const text = f.get(`${k}-${mm}`).trim(); const amount = text ? kost.lesTall(text) : undefined;
      // Et urørt felt har det beregnede beløpet. Det lagres ikke, så det følger med når dieselprisen endres.
      return { table, label, month: `${chosen}-${mm}`, amount: k === 'diesel' && amount === Math.round(t.calc.diesel) ? undefined : amount };
    }));
    const wrong = changes.find(c => c.amount === null);
    if (wrong) return send(res, 400, ledgerPage(me, t, chosen, common, year, { error: `${wrong.label} i ${monthName(wrong.month).toLowerCase()} må være et tall fra 0 og oppover, for eksempel 210 500.`, form: f }));
    for (const c of changes) saveAmount(c.table, t.id, c.month, c.amount);
    go(res, `/regnskap/${t.id}?aar=${chosen}&lagret=1`);
  }

  async function costs(req, res, me, url, post) {
    if (me.role !== 'admin') return denied(res, me);
    const common = () => savedRate('lastebilkost'), year = () => savedRate('lastebilaar'); // felles kostnad per km, og kilometer per år
    const validMonth = s => /^20\d\d-(0[1-9]|1[0-2])$/.test(s || '');
    const list = (status, msg) => {
      const query = new URLSearchParams(req.url.split('?')[1] || ''), month = [msg?.month, query.get('maned'), thisMonth()].find(validMonth);
      const profit = { month, income: new Map(all('SELECT truck_id, amount FROM truck_income WHERE month = ?', month).map(x => [x.truck_id, x.amount])), form: msg?.incomeForm, saved: query.get('lagret') === '1' };
      const trucks = all('SELECT * FROM trucks ORDER BY reg').map(withMonths), key = s => s.replace(/[^\p{L}\p{N}]/gu, '');
      const suggested = all("SELECT DISTINCT folder FROM ddd_files WHERE kind = 'vu' ORDER BY folder").map(x => x.folder).filter(s => !trucks.some(t => key(t.reg) === key(s)));
      send(res, status, costPage(me, trucks, suggested, common(), year(), profit, msg));
    };
    if (url === '/kostnader' && !post) return list(200);
    if (url === '/kostnader/km' && post) {
      const f = await readForm(req), raw = f.get('km') || '', value = kost.lesTall(raw), aar = f.get('aar'), perYear = aar === null ? year() : kost.lesTall(aar);
      if (value === null || value > 1000) return list(400, { error: 'Kostnad per km må være et tall fra 0 til 1 000, for eksempel 12,50.', km: raw.slice(0, 20), aar });
      if (perYear === null || perYear > 1_000_000 || (perYear > 0 && perYear < 1)) return list(400, { error: 'Kilometer per år må være et tall fra 0 til 1 000 000, for eksempel 90 000.', km: raw.slice(0, 20), aar });
      for (const [name, v] of [['lastebilkost', value], ['lastebilaar', perYear]]) run('INSERT INTO rates (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value', name, v);
      return list(200, { ok: 'Tallene er lagret.' });
    }
    if (url === '/kostnader/innkjort' && post) {
      const f = await readForm(req), month = f.get('maned') || '', rows = all('SELECT id, reg FROM trucks').filter(t => f.has('inn-' + t.id)).map(t => { const raw = f.get('inn-' + t.id).trim(); return { ...t, amount: raw ? kost.lesTall(raw) : undefined }; });
      if (!validMonth(month)) return list(400, { error: 'Velg måned og år, for eksempel 2027-01.', incomeForm: f });
      const wrong = rows.find(r => r.amount === null);
      if (wrong) return list(400, { error: `Innkjørt for ${wrong.reg} må være et tall fra 0 og oppover, for eksempel 210 500.`, month, incomeForm: f });
      for (const r of rows) saveAmount('truck_income', r.id, month, r.amount);
      return go(res, `/kostnader?maned=${month}&lagret=1#innkjort`);
    }
    if (url === '/kostnader/ny' && post) {
      const raw = (await readForm(req)).get('reg') || '', reg = kost.lesReg(raw);
      if (!reg) return list(400, { error: 'Skriv et gyldig registreringsnummer, for eksempel AB 12345.', reg: raw.slice(0, 15) });
      const r = run('INSERT INTO trucks (reg) VALUES (?) ON CONFLICT (reg) DO NOTHING', reg);
      return go(res, '/kostnader/' + (r.changes ? r.lastInsertRowid : get('SELECT id FROM trucks WHERE reg = ?', reg).id));
    }
    const [, id, what] = url.match(/^\/kostnader\/(\d{1,15})(?:\/(maned|slett-maned|slett|tidligere))?$/) || [];
    const find = () => { const t = id && get('SELECT * FROM trucks WHERE id = ?', Number(id)); return t && withMonths(t); };
    const f = post ? await readForm(req) : null, t = find();
    if (!t || (what && !post)) return list(404, { error: 'Fant ikke lastebilen.' });
    const show = (status, msg) => send(res, status, truckPage(me, find(), common(), year(), thisMonth(), msg));
    const wrong = label => `«${label}» må være et tall fra 0 og oppover, for eksempel 18 500,50.`;
    if (!post) return show(200);
    if (what === 'slett') { run('DELETE FROM trucks WHERE id = ?', t.id); return go(res, '/kostnader'); }
    if (what === 'tidligere') {
      const raw = (f.get('former') || '').trim(), reg = raw ? kost.lesReg(raw) : '';
      if (reg === null) return show(400, { error: 'Skriv et gyldig registreringsnummer, for eksempel AB 12345.' });
      const taken = reg && all('SELECT id, reg, former FROM trucks').find(x => regKey(x.reg) === regKey(reg) || (x.id !== t.id && regKey(x.former) === regKey(reg)));
      if (taken) return show(400, { error: `${reg} hører til ${taken.reg} fra før.` });
      run('UPDATE trucks SET former = ? WHERE id = ?', reg, t.id);
      return show(200, { ok: reg ? `Avregninger på ${reg} legges nå på ${t.reg}.` : 'Det tidligere nummeret er fjernet.' });
    }
    if (what === 'slett-maned') {
      const n = run('DELETE FROM truck_months WHERE truck_id = ? AND month = ?', t.id, f.get('maned') || '').changes;
      return show(n ? 200 : 404, n ? { ok: 'Måneden er slettet.' } : { error: 'Fant ikke måneden.' });
    }
    if (what === 'maned') {
      const month = f.get('maned') || '', { v, bad } = readNumbers(f, kost.MANED);
      if (!validMonth(month)) return show(400, { error: 'Velg måned og år, for eksempel 2027-01.', monthForm: f });
      if (bad) return show(400, { error: wrong(bad), monthForm: f });
      run(`INSERT INTO truck_months (truck_id, month, km, diesel, verksted, bom, fast, sjafor) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (truck_id, month) DO UPDATE SET
        km = excluded.km, diesel = excluded.diesel, verksted = excluded.verksted, bom = excluded.bom, fast = excluded.fast, sjafor = excluded.sjafor`, t.id, month, v.km, v.diesel, v.verksted, v.bom, kost.fast(t.data), kost.forer(t.data));
      return show(200, { ok: `${monthName(month)} er lagret.` });
    }
    const { v, bad } = readNumbers(f, kost.KALKYLE);
    if (bad) return show(400, { error: wrong(bad), form: f });
    run('UPDATE trucks SET data = ? WHERE id = ?', JSON.stringify(v), t.id);
    show(200, { ok: 'Lagret og regnet ut.' });
  }

  const css = CSS.trim();
  const timesheetJs = fs.readFileSync(path.join(__dirname, 'timelister.js'), 'utf8');
  const dddJs = fs.readFileSync(path.join(__dirname, 'dddmapper.js'), 'utf8');
  const fuelJs = fs.readFileSync(path.join(__dirname, 'drivstoffopp.js'), 'utf8');
  const settlementJs = fs.readFileSync(path.join(__dirname, 'avregningopp.js'), 'utf8');
  const priceJs = fs.readFileSync(path.join(__dirname, 'pris.js'), 'utf8');
  const program = fs.readFileSync(programFile, 'utf8');
  if (!program.includes('<body>')) throw new Error('Fant ikke <body> i programmet.');
  const bar = u => `<nav class="no-print" style="display:flex;flex-wrap:wrap;gap:4px 18px;padding:8px 20px;font-size:14px;background:#fff;color:#16171b;align-items:center;border-top:6px solid #16171b;border-bottom:3px solid #e5372c"><a style="margin-right:auto" href="/">${logo(34, ' style="display:block"')}</a><a style="color:#b8281e" href="/">Startside</a>${
    u.role === 'admin' ? '<a style="color:#b8281e" href="/ddd/mapper">DDD-mapper</a><a style="color:#b8281e" href="/brukere">Brukere</a>' : ''}<a style="color:#b8281e" href="/konto">Min konto og logg ut</a></nav>`;

  const perEmail = limiter(MAX_PER_EMAIL, now), perIp = limiter(MAX_PER_IP, now);
  const dummy = await hashPassword(crypto.randomBytes(16).toString('hex'));
  const tempPassword = () => crypto.randomBytes(12).toString('hex').match(/.{6}/g).join('-');

  const cookie = (req, name) => (req.headers.cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith(name + '='))?.slice(name.length + 1) || '';
  const setConnect = (res, value, age) => res.appendHeader('Set-Cookie', `${CONNECT_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`);
  function session(req) {
    const raw = cookie(req, COOKIE);
    if (!raw) return null;
    const token = sha(raw), t = now();
    const s = get('SELECT s.created, s.seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?', token);
    if (!s) return null;
    if (s.blocked || t - s.seen > IDLE || t - s.created > MAX_AGE) { run('DELETE FROM sessions WHERE token = ?', token); return null; }
    if (t - s.seen > MINUTE) run('UPDATE sessions SET seen = ? WHERE token = ?', t, token);
    return { ...s, token };
  }
  function startSession(res, userId) {
    const raw = crypto.randomBytes(32).toString('base64url'), t = now();
    run('DELETE FROM sessions WHERE seen < ? OR created < ?', t - IDLE, t - MAX_AGE);
    run('INSERT INTO sessions (token, user_id, created, seen) VALUES (?, ?, ?, ?)', sha(raw), userId, t, t);
    res.setHeader('Set-Cookie', `${COOKIE}=${raw}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE / 1000}`);
  }

  const send = (res, status, body, type = 'text/html; charset=utf-8') => { res.statusCode = status; res.setHeader('Content-Type', type); res.end(body); };
  const go = (res, to) => { res.statusCode = 303; res.setHeader('Location', to); res.end(); };

  function readBody(req, max) {
    return new Promise((resolve, reject) => {
      let size = 0; const parts = [];
      req.on('data', d => { size += d.length; if (size <= max) parts.push(d); });
      req.on('end', () => size > max ? reject(Object.assign(new Error('For stor forespørsel'), { status: 413 })) : resolve(Buffer.concat(parts)));
      req.on('error', reject);
    });
  }
  const readForm = async req => new URLSearchParams((await readBody(req, 10_000)).toString('utf8'));
  // Skjemaer godtas bare fra våre egne sider.
  function sameSite(req) {
    const site = req.headers['sec-fetch-site'];
    if (site) return site === 'same-origin';
    try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
  }

  async function setup(req, res) {
    const f = await readForm(req), ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
    const name = (f.get('navn') || '').trim().slice(0, 100), email = normEmail(f.get('epost')), password = f.get('ny') || '';
    const fail = (status, error) => send(res, status, setupPage({ error, name, email }));
    if (perIp.blocked(ip)) return fail(429, 'For mange forsøk. Vent 15 minutter og prøv igjen.');
    perIp.hit(ip);
    // Bare eierens adresse (ADMIN_EPOST) kan brukes. Meldingen røper ikke hva som var feil.
    if (!setupCode || sha((f.get('kode') || '').trim()) !== sha(setupCode) || email !== owner) return fail(401, 'Engangskoden eller e-postadressen stemmer ikke.');
    if (!name) return fail(400, 'Fyll inn navn.');
    if (password !== (f.get('ny2') || '')) return fail(400, 'De to passordene er ikke like.');
    if (passwordError(password)) return fail(400, passwordError(password));
    const hashed = await hashPassword(password);
    // Lagres bare hvis ingen andre rakk å opprette en konto imens.
    const r = run("INSERT INTO users (name, email, password, role, last_login) SELECT ?, ?, ?, 'admin', ? WHERE NOT EXISTS (SELECT 1 FROM users)", name, email, hashed, now());
    if (!r.changes) return go(res, '/logg-inn');
    setupCode = '';
    perIp.clear(ip);
    startSession(res, Number(r.lastInsertRowid));
    go(res, '/');
  }

  async function login(req, res) {
    const f = await readForm(req), email = normEmail(f.get('epost')).slice(0, 200), password = f.get('passord') || '';
    const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
    if (perEmail.blocked(email) || perIp.blocked(ip)) return send(res, 429, loginPage(email, 'For mange forsøk. Vent 15 minutter og prøv igjen.'));
    perEmail.hit(email); perIp.hit(ip); // telles før sjekken, så samtidige forsøk ikke slipper forbi
    const u = get('SELECT * FROM users WHERE email = ?', email);
    const right = password.length <= MAX_PASSWORD && await checkPassword(password, u ? u.password : dummy);
    // Les på nytt: brukeren kan ha blitt sperret mens passordet ble sjekket.
    const fresh = u && get('SELECT * FROM users WHERE id = ?', u.id);
    if (!right || !fresh || fresh.blocked || fresh.password !== u.password) return send(res, 401, loginPage(email, 'Feil e-post eller passord.'));
    perEmail.clear(email); perIp.clear(ip);
    run('UPDATE users SET last_login = ? WHERE id = ?', now(), u.id);
    startSession(res, u.id);
    // Kom brukeren hit for å koble til en PC, fortsetter vi der.
    const connect = '/ddd/koble/' + cookie(req, CONNECT_COOKIE), resume = CONNECT.test(connect);
    if (resume) setConnect(res, '', 0);
    go(res, fresh.must_change ? '/konto' : resume ? connect : '/');

  }

  async function changePassword(req, res, me) {
    const f = await readForm(req), old = f.get('naa') || '', next = f.get('ny') || '';
    const fail = (status, text) => send(res, status, accountPage(me, text));
    if (next !== (f.get('ny2') || '')) return fail(400, 'De to nye passordene er ikke like.');
    if (passwordError(next)) return fail(400, passwordError(next));
    if (next === old) return fail(400, 'Det nye passordet må være et annet enn det gamle.');
    if (perEmail.blocked(me.email)) return fail(429, 'For mange forsøk. Vent 15 minutter og prøv igjen.');
    perEmail.hit(me.email);
    if (old.length > MAX_PASSWORD || !await checkPassword(old, me.password)) return fail(401, 'Passordet du har nå, stemmer ikke.');
    const hashed = await hashPassword(next);
    // Gjelder bare hvis kontoen er uendret siden vi sjekket den.
    if (!run('UPDATE users SET password = ?, must_change = 0 WHERE id = ? AND password = ? AND blocked = 0', hashed, me.id, me.password).changes) return go(res, '/');
    perEmail.clear(me.email);
    run('DELETE FROM sessions WHERE user_id = ?', me.id);
    startSession(res, me.id);
    send(res, 200, accountPage({ ...me, must_change: 0 }, '', 'Passordet er byttet. Andre enheter er logget ut.'));
  }

  const listUsers = () => all('SELECT * FROM users ORDER BY name COLLATE NOCASE, id');
  async function changeUsers(req, res, me, what) {
    const f = await readForm(req);
    const show = (status, extra) => send(res, status, usersPage(me, listUsers(), extra));
    const temp = what === 'ny' || what === 'passord' ? tempPassword() : '';
    const hashed = temp && await hashPassword(temp);
    // Hashing tar litt tid. Sjekk at administratoren fortsatt har tilgang.
    const still = session(req);
    if (!still || still.role !== 'admin') return go(res, '/');

    if (what === 'ny') {
      const name = (f.get('navn') || '').trim().slice(0, 100), email = normEmail(f.get('epost')), role = f.get('rolle') === 'admin' ? 'admin' : 'user';
      if (!name || !validEmail(email)) return show(400, { error: 'Fyll inn navn og en gyldig e-postadresse.', name, email });
      if (get('SELECT 1 AS x FROM users WHERE email = ?', email)) return show(409, { error: 'Det finnes allerede en bruker med den e-postadressen.', name, email });
      run('INSERT INTO users (name, email, password, role, must_change) VALUES (?, ?, ?, ?, 1)', name, email, hashed, role);
      return show(200, { ok: `${name} er opprettet.`, temp: { name, password: temp } });
    }
    const u = get('SELECT * FROM users WHERE id = ?', Number(f.get('id')) || 0);
    if (!u) return show(404, { error: 'Fant ikke brukeren.' });
    if (u.id === me.id) return show(400, { error: 'Du kan ikke endre din egen tilgang her.' }); // slik er det alltid minst én administrator
    if (what === 'sperr') {
      run('UPDATE users SET blocked = ? WHERE id = ?', u.blocked ? 0 : 1, u.id);
      run('DELETE FROM sessions WHERE user_id = ?', u.id);
      return show(200, { ok: u.blocked ? `${u.name} har tilgang igjen.` : `${u.name} er sperret og logget ut.` });
    }
    if (what === 'rolle') {
      run('UPDATE users SET role = ? WHERE id = ?', u.role === 'admin' ? 'user' : 'admin', u.id);
      return show(200, { ok: `${u.name} er nå ${u.role === 'admin' ? 'vanlig bruker' : 'administrator'}.` });
    }
    run('UPDATE users SET password = ?, must_change = 1 WHERE id = ?', hashed, u.id);
    run('DELETE FROM sessions WHERE user_id = ?', u.id);
    run('DELETE FROM devices WHERE user_id = ?', u.id);
    perEmail.clear(u.email);
    return show(200, { temp: { name: u.name, password: temp } });
  }

  async function handle(req, res) {
    const url = req.url.split('?')[0], post = req.method === 'POST';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) return send(res, 405, 'Ikke tillatt', 'text/plain; charset=utf-8');
    if (url === '/helse') return send(res, 200, 'ok', 'text/plain');
    if (url === '/stil.css') return send(res, 200, css, 'text/css; charset=utf-8');
    if (req.headers.authorization && (post ? url === '/ddd/fil' : url === '/ddd/enhet')) return fromDevice(req, res, post);
    if (post && url === '/foresporsel') return priceRequest(req, res);
    if (post && !sameSite(req)) return send(res, 403, 'Forespørselen kom ikke fra portalen.', 'text/plain; charset=utf-8');

    if (setupCode) {
      if (url !== '/oppstart') return go(res, '/oppstart');
      return post ? setup(req, res) : send(res, 200, setupPage());
    }
    const me = session(req);
    if (url === '/logg-inn') {
      if (post) return login(req, res);
      return me ? go(res, '/') : send(res, 200, loginPage());
    }
    if (!me) {
      const hash = !post && CONNECT.exec(url)?.[1];
      if (hash) setConnect(res, hash, 900);
      return go(res, '/logg-inn');
    }

    if (url === '/logg-ut' && post) {
      run('DELETE FROM sessions WHERE token = ?', me.token);
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
      return go(res, '/logg-inn');
    }
    if (url === '/konto') return post ? changePassword(req, res, me) : send(res, 200, accountPage(me));
    if (me.must_change) return go(res, '/konto');
    if (url === '/' && !post) return send(res, 200, homePage(me));
    if (url === '/ddd' && !post) return sendProgram(res, me);
    if (url === '/dddmapper.js' && !post) return send(res, 200, dddJs, 'text/javascript; charset=utf-8');
    if (url.startsWith('/ddd/')) return dddFiles(req, res, me, url, post);
    if (url === '/pris.js' && !post) return send(res, 200, priceJs, 'text/javascript; charset=utf-8');
    if (url === '/prising/rute' && post) return route(req, res);
    if (url === '/prising/bommer' && !post) return sendTolls(res);
    if (url === '/prising' || url === '/prising/varebil') {
      const type = url === '/prising' ? 'lastebil' : 'varebil';
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
      if (!post) return send(res, 200, pricePage(me, getRates(), type, !!findRoute));
      return me.role === 'admin' ? saveRates(req, res, me, type) : send(res, 403, pricePage(me, getRates(), type, !!findRoute, 'Bare administrator kan endre satsene.'));
    }
    if (url === '/timelister.js' && !post) return send(res, 200, timesheetJs, 'text/javascript; charset=utf-8');
    if (url === '/hms' || url.startsWith('/hms/')) return hms(req, res, me, url, post);
    if (url === '/timelister' || url.startsWith('/timelister/')) return timesheets(req, res, me, url, post);
    if (url === '/drivstoffopp.js' && !post) return send(res, 200, fuelJs, 'text/javascript; charset=utf-8');
    if (url === '/avregningopp.js' && !post) return send(res, 200, settlementJs, 'text/javascript; charset=utf-8');
    if (url === '/regnskap' || url.startsWith('/regnskap/')) return ledger(req, res, me, url, post);
    if (url === '/kostnader' || url.startsWith('/kostnader/')) return costs(req, res, me, url, post);
    if (url === '/brukere' || url.startsWith('/brukere/')) {
      if (me.role !== 'admin') return send(res, 403, html('Ingen tilgang', `${topBar(me)}<main class="page"><h1>Bare administrator har tilgang hit</h1></main>`));
      if (url === '/brukere' && !post) return send(res, 200, usersPage(me, listUsers()));
      const what = url.slice('/brukere/'.length);
      if (post && ['ny', 'sperr', 'passord', 'rolle'].includes(what)) return changeUsers(req, res, me, what);
      if (!post) return go(res, '/brukere');
    }
    send(res, 404, html('Finnes ikke', `${topBar(me)}<main class="page"><h1>Siden finnes ikke</h1></main>`));
  }

  const server = http.createServer((req, res) => handle(req, res).catch(e => {
    if (!e.status) console.error('Feil:', e.message);
    if (!res.headersSent) send(res, e.status || 500, 'Noe gikk galt. Prøv igjen.', 'text/plain; charset=utf-8'); else res.end();
  }));
  server.on('close', () => db.close());
  server.setupCode = setupCode;
  server.checkMail = () => box()?.refresh ? mail.sjekk() : null;
  return server;
}

module.exports = { createApp };

if (require.main === module) {
  const dir = process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.DATA_DIR;
  const port = Number(process.env.PORT) || 8080;
  if (!dir) { console.error('Mangler disk: legg til et volum i Railway, ellers forsvinner brukerne ved hver publisering.'); process.exit(1); }
  createApp({
    dbFile: path.join(dir, 'brukere.db'),
    programFile: path.join(__dirname, 'program.html'),
    adminEmail: process.env.ADMIN_EPOST,
    routeKey: process.env.BOMPENGE_NOKKEL,
    resend: { key: process.env.RESEND_NOKKEL, from: process.env.RESEND_AVSENDER },
    startRates: { dogn: process.env.PRIS_DOGN, km: process.env.PRIS_KM, farlig: process.env.PRIS_FARLIG,
      vmin: process.env.VAREBIL_MIN, vtimer: process.env.VAREBIL_TIMER, vtime: process.env.VAREBIL_TIME, vkm: process.env.VAREBIL_KM }
  }).then(server => {
    setInterval(() => server.checkMail(), 15 * MINUTE).unref();
    server.listen(port, () => {
      console.log('Portalen kjører på port ' + port);
      if (server.setupCode) console.log('Engangskode for første innlogging: ' + server.setupCode);
    });
    process.on('SIGTERM', () => { server.close(() => process.exit(0)); server.closeIdleConnections(); setTimeout(() => process.exit(0), 5000).unref(); });
  }).catch(e => { console.error('Kunne ikke starte: ' + e.message); process.exit(1); });
}
