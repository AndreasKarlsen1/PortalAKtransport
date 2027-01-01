# DDD-analyse – kjøre- og hviletid

Åpne `DDD-analyse.html` i Edge, Chrome eller Firefox og slipp inn DDD-filer. Ingen installasjon, og ingen data sendes ut.

## Filer som leses
- Førerkort, gen1 og gen2
- Fartsskriver/kjøretøy, gen1, gen2 og gen2 versjon 2

Kortdata går foran kjøretøydata. Kjøretøydata fyller bare hull. Digitale signaturer kontrolleres ikke.

## Regler som kontrolleres (forordning 561/2006)
| Regel | Krav |
|---|---|
| Pause, art. 7 | 45 min etter 4:30 kjøring, eller 15 + 30 min i den rekkefølgen |
| Daglig kjøring, art. 6 nr. 1 | 9 t, eller 10 t to ganger per uke |
| Ukentlig kjøring, art. 6 nr. 2 | 56 t |
| To uker, art. 6 nr. 3 | 90 t |
| Døgnhvil, art. 8 | 11 t, delt 3 + 9 t, eller 9 t inntil tre ganger mellom ukehviler |
| To førere, art. 8 nr. 5 | 9 t innen 30 t |
| Ukehvil, art. 8 nr. 6 | 45 t eller redusert 24 t, senest etter seks 24-timersperioder |
| Kompensasjon | Samlet, innen utgangen av tredje uke etter |
| Ferge/tog, art. 9 | Inntil to avbrudd, til sammen høyst 1 t |

## Tolkninger
- Tid uten registrering regnes som hvile. Dette kan slås av, og da regnes den ikke som hvile.
- Fergeturer vises med tid, hva som er registrert om bord og om avbrutt hvil er godtatt. Bare turer føreren har registrert i fartsskriveren, vises.
- Mangler det registreringer i 14 døgn eller mer, varsles det om at perioden ikke er kontrollert. Bruddene regnes likt som før.
- En hvil på 7–9 timer avslutter den daglige kjøreperioden, men gir brudd på døgnhvilen. Kortere hvil gjør at kjøringen summeres videre.
- Fire eller flere reduserte døgnhviler: hvil som går over i ukehvil, telles ikke med.
- Hvile helt i starten av dataene antas å være fullført.
- Siste aktivitet på kortets nyeste dag har ukjent slutt og tas ikke med.
- Uker følger norsk tid, eller UTC hvis det er valgt.
- «Tillat to korte ukehviler på rad» er på som standard. Unntaket gjelder internasjonal godstransport og krever minst to normale i fire uker. Slå det av for førere som bare kjører i Norge. Vilkårene om sted og kompensasjon før neste ukehvil må kontrolleres manuelt.
- «Tillat 1 eller 2 timer ekstra kjøring hjem til ukehvil» er på som standard (art. 12). Inntil 1 time krever ukehvil på minst 24 t. Inntil 2 timer krever minst 45 t og 30 min pause rett før, tolket som høyst 2 timer kjøring etter pausen. Hvilen må starte innen 15 timer (21 med to førere). Den ekstra tiden må tas igjen innen tredje uke etter. Sted, årsak og håndskrevet merknad må sjekkes for hånd.
- Alvorlighetsgradene bygger på EUs brudd-tabeller og er veiledende.

## Ikke med
Andre unntak etter art. 12 (uforutsette forhold) enn ekstra kjøring hjem til ukehvil, 12-dagersregelen, utsatt døgnhvil for turbuss, avbrutt ukehvil på ferge utover hovedregelen, AETR, nasjonale unntak, arbeidstidsregler, overnatting i kjøretøyet, hjemreise hver fjerde uke og manipulasjonskontroll.

## Endre programmet
Kildekoden ligger i `kilde/`. Reglene er i `js/regler.js`, og forklaringene brukeren ser, er i `js/tekst.js`. Lim innholdet i `kilde/bygg.txt` inn i PowerShell fra denne mappen for å bygge på nytt. Testene ligger i `kilde/DDD-tester.html`.

## Nettportalen

`server/server.js` er innloggingen foran programmet. Den bruker bare det som følger med Node, og lagrer alt i én SQLite-fil. Administrator kan lagre DDD-filer under `/ddd/mapper`. Portalen leser filen og legger den i mappen til riktig fører (førerkort) eller bil (registreringsnummer). En PC kan godkjennes under `/ddd/koble/<avtrykk>` og får da bare lov til å legge inn filer. Filer som bare sjekkes under `/ddd`, blir i nettleseren og sendes aldri til serveren.

Railway trenger et volum (brukerlisten ligger der) og variabelen `ADMIN_EPOST`. Første gang åpnes `/oppstart`. Den godtar bare denne adressen sammen med engangskoden som står i Railway-loggen, og stenges når passordet er satt.

Under `/hms` ligger HMS-dokumenter. Alle innloggede kan lese dem, og bare administrator legger inn og sletter.

Under `/kostnader` fører administrator kostnader per lastebil. Utregningen ligger i `server/kostnad.js`. Under `/regnskap/avregning` leses avregninger i PDF (`server/avregning.js`), og beløpene legges på riktig bil når de er godkjent. `server/epost.js` henter nye avregninger fra e-postmappen «Avregning» hvert kvarter, med lesetilgang (Mail.Read) som eieren gir selv.

Testene i `server/test.js` kjøres hver gang Docker-bildet bygges. Feiler de, blir ikke versjonen lagt ut.
