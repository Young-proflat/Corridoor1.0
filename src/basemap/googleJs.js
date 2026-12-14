import { GOOGLE_MAPS_KEY } from '../config.js';

/** @type {google.maps.Map|null} */
let map = null;
let scriptPromise = null;
let authFailed = false;

/** True once Google rejected the key (billing off, referrer blocked, invalid key). */
export function isGoogleAuthFailed() {
  return authFailed;
}

const MAP_TYPES = {
  satellite: 'satellite',
  roadmap: 'roadmap',
  hybrid: 'hybrid',
  terrain: 'terrain',
};

/**
 * Load Maps JavaScript API + Places.
 * @see https://developers.google.com/maps/documentation/javascript/demo-key
 */
export function loadGoogleMapsApi() {
  if (window.google?.maps) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  if (!GOOGLE_MAPS_KEY) {
    return Promise.reject(new Error('VITE_GOOGLE_MAPS_KEY is not set in .env'));
  }

  scriptPromise = new Promise((resolve, reject) => {
    window.gm_authFailure = () => {
      authFailed = true;
      window.dispatchEvent(new CustomEvent('korridor:google-auth-failure'));
    };
    const cb = '__korridorGoogleInit';
    window[cb] = () => {
      delete window[cb];
      resolve();
    };
    const s = document.createElement('script');
    s.src =
      `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GOOGLE_MAPS_KEY)}` +
      `&libraries=places&v=weekly&loading=async&callback=${cb}`;
    s.async = true;
    s.onerror = () => reject(new Error('Failed to load Google Maps JavaScript API.'));
    document.head.appendChild(s);
  });

  return scriptPromise;
}

/**
 * Show standalone 2D Google Map (hides Cesium canvas completely).
 * @param {'satellite'|'roadmap'|'hybrid'|'terrain'} mapType
 * @param {Cesium.Viewer} [viewer]
 */
export async function showGoogleJsBasemap(mapType, viewer) {
  await loadGoogleMapsApi();
  const el = document.getElementById('googleMapLayer');
  if (!el) throw new Error('#googleMapLayer element missing from index.html');

  const cesiumEl = document.getElementById('cesiumContainer');
  if (cesiumEl) cesiumEl.hidden = true;

  el.hidden = false;
  el.setAttribute('aria-hidden', 'false');

  // Seed initial center from Cesium camera if available.
  let center = { lat: 9.082, lng: 8.6753 };
  let zoom = 6;
  const carto = viewer?.camera?.positionCartographic;
  if (carto) {
    center = {
      lat: (carto.latitude * 180) / Math.PI,
      lng: (carto.longitude * 180) / Math.PI,
    };
    if (carto.height < 50_000) zoom = 13;
    else if (carto.height < 250_000) zoom = 10;
  }

  const typeId = MAP_TYPES[mapType] ?? MAP_TYPES.hybrid;
  if (!map) {
    map = new google.maps.Map(el, {
      center,
      zoom,
      mapTypeId: typeId,
      gestureHandling: 'greedy',
      clickableIcons: true,
      keyboardShortcuts: true,
      zoomControl: true,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
      rotateControl: false,
      scaleControl: true,
    });
  } else {
    map.setMapTypeId(typeId);
  }

  google.maps.event.trigger(map, 'resize');
}

export function hideGoogleJsBasemap(viewer) {
  const el = document.getElementById('googleMapLayer');
  if (el) {
    el.hidden = true;
    el.setAttribute('aria-hidden', 'true');
  }
  const cesiumEl = document.getElementById('cesiumContainer');
  if (cesiumEl) cesiumEl.hidden = false;
  if (viewer && !viewer.isDestroyed()) {
    viewer.resize();
    viewer.scene.requestRender();
  }
}

export function getGoogleMap() {
  return map;
}
