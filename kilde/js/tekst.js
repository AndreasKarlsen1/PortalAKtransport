/* Forklarer funnene fra regelmotoren i vanlige setninger. Tid er minutter. */
(function (root) {
  'use strict';
  const L = Regler.LIMITS, DAY = 1440, NB = '\u00a0';

  /* 310 -> «5 t 10 min» */
  function tid(m) {
    if (m === null || m === undefined) return '–';
    m = Math.round(m);
    const h = Math.floor(m / 60), r = m % 60;
    return h && r ? h + NB + 't ' + r + NB + 'min' : h ? h + NB + 't' : r + NB + 'min';
  }
  /* 8970 -> «6 døgn 5 t 30 min» */
  function dogn(m) {
    const d = Math.floor(m / DAY), r = Math.round(m) % DAY;
    return d ? d + NB + 'døgn' + (r ? ' ' + tid(r) : '') : tid(m);
  }

  /* Gir { tittel, hva, avvik, regel }. fmt gjør et tidspunkt om til tekst. */
  function forklar(v, fmt) {
    const mer = tid(v.value - v.limit) + ' for mye', mindre = tid(v.limit - v.value) + ' for lite';
    switch (v.rule) {
      case 'pause': return {
        tittel: 'For lang kjøring uten pause',
        hva: `Kjørte ${tid(v.value)} uten godkjent pause. Grensen er ${tid(v.limit)}.`, avvik: mer,
        regel: v.text.includes('to deler')
          ? 'Etter 4 t 30 min kjøring kreves 45 min pause. I turbuss kan den deles i to deler på minst 15 min hver.'
          : 'Etter 4 t 30 min kjøring kreves 45 min pause. Den kan deles i to: først minst 15 min, så minst 30 min.'
      };
      case 'daglig kjøretid': return {
        tittel: 'For mye kjøring før døgnhvilen',
        hva: `Kjørte ${tid(v.value)}. ` + (v.limit === L.daily ? 'Grensen var 9 t, fordi ukens to dager med inntil 10 t var brukt opp.' : 'Grensen er 10 t.') +
          (v.to - v.from > DAY ? ' Perioden ble så lang fordi det ikke var noen lang nok hvile imellom.' : ''), avvik: mer,
        regel: 'Føreren kan kjøre 9 t mellom to døgnhviler. To ganger i uken er 10 t lov. Er hvilen for kort, regnes kjøringen før og etter den sammen.'
      };
      case 'døgnhvil': return {
        tittel: 'For kort døgnhvil',
        hva: `Lengste hvile fra ${fmt(v.from)} til ${fmt(v.to)} var ${tid(v.value)}. Kravet var ${tid(v.limit)}` +
          (v.limit === L.rest ? ', fordi de tre tillatte korte hvilene var brukt opp.' : '.'), avvik: mindre,
        regel: v.to - v.from > DAY
          ? 'Med to førere må hver av dem ha minst 9 t hvile innen 30 timer etter forrige hvile.'
          : 'Innen 24 timer etter forrige hvile kreves 11 t ny hvile. Den kan kortes til 9 t inntil tre ganger mellom to ukehviler, eller deles i 3 t og 9 t.'
      };
      case 'ukentlig kjøretid': return {
        tittel: 'For mye kjøring på én uke', hva: `Kjørte ${tid(v.value)} denne uken. Grensen er ${tid(v.limit)}.`, avvik: mer,
        regel: 'Føreren kan kjøre høyst 56 t fra mandag til søndag.'
      };
      case 'to ukers kjøretid': return {
        tittel: 'For mye kjøring på to uker', hva: `Kjørte ${tid(v.value)} på to uker etter hverandre. Grensen er ${tid(v.limit)}.`, avvik: mer,
        regel: 'Føreren kan kjøre høyst 90 t til sammen i to uker etter hverandre.'
      };
      case 'ukehvil': return v.limit === L.sixDays ? {
        tittel: 'Ukehvilen kom for sent',
        hva: v.text.includes('fortsatt uten') ? `Det har gått ${dogn(v.value)} uten ukehvil når dataene slutter. Grensen er 6 døgn.` : `Det gikk ${dogn(v.value)} før ukehvilen startet. Grensen er 6 døgn.`,
        avvik: dogn(v.value - v.limit) + ' for sent',
        regel: 'En ny ukehvil må starte senest seks døgn etter at den forrige sluttet.'
      } : {
        tittel: 'Mangler lang ukehvil',
        hva: v.text + '. ' + (v.value ? `Den lengste korte ukehvilen var ${tid(v.value)}.` : 'Fant heller ingen kort ukehvil på minst 24 t.'), avvik: v.value ? mindre : '',
        regel: 'En vanlig ukehvil er minst 45 t. Den kan kortes til 24 t. To korte på rad er bare tillatt i internasjonal godstransport, og da må minst to av fire ukehviler være på 45 t.'
      };
      case 'kompensasjon': return v.art === 'Art. 12' ? {
        tittel: 'Ekstra kjøring er ikke tatt igjen', hva: `Fant ikke ${tid(v.limit)} ekstra hvile innen ${fmt(v.to)}.`, avvik: '',
        regel: 'Ekstra kjøring hjem til ukehvil må tas igjen som like mye hvile, samlet og sammen med en annen hvile, før slutten av tredje uke etter.'
      } : {
        tittel: 'Kort ukehvil er ikke tatt igjen', hva: `Fant ikke ${tid(v.limit)} ekstra hvile innen ${fmt(v.to)}.`, avvik: '',
        regel: 'Når ukehvilen kortes, må timene som mangler tas igjen samlet før slutten av tredje uke etter. De legges til en annen hvile på minst 9 t.'
      };
    }
    return { tittel: v.text, hva: `Registrert ${tid(v.value)}, krav ${tid(v.limit)}.`, avvik: '', regel: '' };
  }

  root.Tekst = { tid, dogn, forklar };
})(typeof window !== 'undefined' ? window : globalThis);
