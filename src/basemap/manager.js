import {
  hideGoogleJsBasemap,
  showGoogleJsBasemap,
} from './googleJs.js';
import { createBasemapLayer, isGoogleBasemapId, parseBasemapError } from './layers.js';
import {
  GOOGLE_BASEMAP_MODE,
  GOOGLE_ION_ASSET_ID,
  GOOGLE_MAPS_KEY,
} from '../config.js';
import { createLogger } from '../ui/logger.js';

const log = createLogger('basemap');

/** @type {'cesium'|'google-js'|null} */
let activeMode = null;

function googleJsType(id) {
  if (id === 'google-roadmap') return 'roadmap';
  if (id === 'google-hybrid') return 'hybrid';
  if (id === 'google-terrain') return 'terrain';
  if (id === 'google-satellite') return 'satellite';
  return 'hybrid';
}

function isMapTilesDenied(err) {
  const msg = parseBasemapError(err).toLowerCase();
  return (
    msg.includes('map tiles api') ||
    msg.includes('tile.googleapis.com') ||
    msg.includes('accessnotconfigured') ||
    msg.includes('permission_denied') ||
    err?.statusCode === 403
  );
}

/**
 * Apply a basemap by id.
 *
 * Google modes:
 *  - `full` (default): Maps JS underlay with POI icons/labels + Cesium 3D overlay
 *  - `tiles`: Cesium Map Tiles first; falls back to full on 403
 *
 * Cesium keeps buildings, routes, GPS, weather in both modes.
 *
 * @param {Cesium.Viewer} viewer
 * @param {string} id
 */
export async function applyBasemap(viewer, id) {
  log.info(`applying basemap "${id}" (google mode: ${GOOGLE_BASEMAP_MODE})`);
  if (!isGoogleBasemapId(id)) {
    await applyCesiumBasemap(viewer, id);
    return { mode: 'cesium', id, features: 'none' };
  }

  // Ion Google 2D asset → Cesium-native tiles only
  if (GOOGLE_ION_ASSET_ID) {
    await applyCesiumBasemap(viewer, id);
    return { mode: 'cesium', id, features: 'tiles' };
  }

  if (!GOOGLE_MAPS_KEY) {
    throw new Error('Google basemap needs VITE_GOOGLE_MAPS_KEY in .env');
  }

  // Full Google basemap (icons, labels, hybrid/terrain) — preferred for Demo Keys
  if (GOOGLE_BASEMAP_MODE === 'full') {
    await applyGoogleJsBasemap(viewer, id);
    return { mode: 'google-js', id, features: 'full' };
  }

  // tiles mode: try Map Tiles, then fall back to full JS
  try {
    await applyCesiumBasemap(viewer, id);
    return { mode: 'cesium', id, features: 'tiles' };
  } catch (err) {
    if (!isMapTilesDenied(err)) throw err;
    log.warn('Map Tiles API unavailable — using full Google Maps JS basemap.', err);
    await applyGoogleJsBasemap(viewer, id);
    return { mode: 'google-js', id, features: 'full', usedFallback: true };
  }
}

async function applyCesiumBasemap(viewer, id) {
  deactivateGoogleJs(viewer);
  const layer = await createBasemapLayer(id);
  viewer.imageryLayers.removeAll();
  viewer.imageryLayers.add(layer);
  activeMode = 'cesium';
  viewer.scene.requestRender();
  window.dispatchEvent(new CustomEvent('korridor:basemap-mode', { detail: { mode: activeMode } }));
}

async function applyGoogleJsBasemap(viewer, id) {
  await showGoogleJsBasemap(googleJsType(id), viewer);
  activeMode = 'google-js';
  window.dispatchEvent(new CustomEvent('korridor:basemap-mode', { detail: { mode: activeMode } }));
}

function deactivateGoogleJs(viewer) {
  hideGoogleJsBasemap(viewer);
}

export function getActiveBasemapMode() {
  return activeMode;
}

export { isGoogleBasemapAvailable, parseBasemapError } from './layers.js';
