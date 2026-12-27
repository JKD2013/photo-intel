// Shows a point on a map. This module only ever receives two numbers: it has no
// access to the photo, its name or any other metadata.
export async function drawMap(el, { lat, lon }, tiles, onTilesFailed) {
  const L = await import('./vendor/leaflet.js');
  if (!el.isConnected) return null;
  const map = L.map(el, { center: [lat, lon], zoom: 13, scrollWheelZoom: false, fadeAnimation: false, zoomAnimation: !matchMedia('(prefers-reduced-motion: reduce)').matches });
  let loaded = 0; let failed = 0;
  L.tileLayer(tiles.url, { maxZoom: 19, attribution: tiles.attribution.replace(/[<>&]/g, ''), referrerPolicy: 'strict-origin-when-cross-origin' })
    .on('tileload', () => { loaded += 1; })
    .on('tileerror', () => { failed += 1; if (failed === 3 && loaded === 0) onTilesFailed(); })
    .addTo(map);
  map.attributionControl.setPrefix(false);
  L.marker([lat, lon], { icon: L.divIcon({ className: 'pin', iconSize: [18, 18] }), keyboard: false, interactive: false, alt: '' }).addTo(map);
  return map;
}
