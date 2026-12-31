/* Finner mappen en DDD-fil hører til: førerkort etter førerens navn, bilfiler etter
 * registreringsnummer. Brukes av portalen. */
(function (root) {
  'use strict';
  const key = s => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const clean = s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  const title = s => s.toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

  /* Mappenavnet filen hører til, eller null når filen mangler navn eller nummer. */
  function folderFor(parsed) {
    if (parsed.kind === 'card') {
      const d = parsed.drivers[0] || {};
      return title(clean(`${d.firstNames || ''} ${d.surname || ''}`)) || null;
    }
    const n = clean(((parsed.vehicle && parsed.vehicle.reg && parsed.vehicle.reg.number) || '').toUpperCase());
    return key(n) ? n.replace(/^([A-ZÆØÅ]{2})\s*(\d{4,5})$/, '$1 $2') : null;
  }

  root.Mapper = { folderFor };
})(typeof window !== 'undefined' ? window : globalThis);
