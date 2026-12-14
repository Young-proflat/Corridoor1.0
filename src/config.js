// ─── Korridor app configuration ────────────────────────────────────────────────

const envOsrm = (import.meta.env.VITE_OSRM_URL ?? '').trim();
export const OSRM_BASE =
  envOsrm || (import.meta.env.DEV ? '/osrm' : 'https://router.project-osrm.org');

/** Extra alternative routes (0 = fastest only, 1 = one alternative, etc.) */
export const ROUTE_ALTERNATIVES = Number(import.meta.env.VITE_ROUTE_ALTERNATIVES ?? 1);

/** OSRM geometry detail: 'full' hugs curves and roundabouts accurately */
export const ROUTE_OVERVIEW = import.meta.env.VITE_ROUTE_OVERVIEW ?? 'full';

export const CESIUM_TOKEN = import.meta.env.VITE_CESIUM_TOKEN ?? '';

/**
 * Google Maps Platform key (Demo Key or full key).
 * Accepts VITE_GOOGLE_MAPS_KEY or VITE_GOOGLE_API_KEY in .env.
 * Server-side geocoding also reads GOOGLE_API_KEY via the Vite proxy.
 */
export const GOOGLE_MAPS_KEY =
  import.meta.env.VITE_GOOGLE_MAPS_KEY ??
  import.meta.env.VITE_GOOGLE_API_KEY ??
  '';

export const HAS_GOOGLE_MAPS = GOOGLE_MAPS_KEY.length > 0;

/** Optional Ion asset for Google 2D tiles (alternative to API key). */
export const GOOGLE_ION_ASSET_ID = import.meta.env.VITE_GOOGLE_ION_ASSET_ID ?? '';

/**
 * Google basemap strategy:
 *  - `tiles` (default) → Cesium Map Tiles API draped on the 3D globe (zero parallax; falls back to JS on 403)
 *  - `full`  → Maps JS underlay (2D) with Cesium 3D on top
 */
export const GOOGLE_BASEMAP_MODE =
  (import.meta.env.VITE_GOOGLE_BASEMAP_MODE ?? 'tiles').toLowerCase() === 'full'
    ? 'full'
    : 'tiles';

/**
 * Default basemap: use Cesium-native 3D-draped imagery so roads, terrain,
 * 3D buildings, and routes share one projection with zero mouse-drag parallax.
 */
export const DEFAULT_BASEMAP = GOOGLE_ION_ASSET_ID
  ? 'google-hybrid'
  : CESIUM_TOKEN
  ? 'bing-aerial-labels'
  : 'osm';

/**
 * true → Google Photorealistic 3D tiles (hides 2D basemap picker).
 * Keep false so Google 2D basemap + OSM/Cesium 3D buildings compose together.
 */
export const USE_GOOGLE_PHOTOREALISTIC = false;

export const THEME = {
  buildingTall: '#ff6b6b',
  buildingMid: '#feca57',
  buildingLow: '#1dd1a1',
  buildingBase: '#54a0ff',
  buildingAlpha: 0.95,
  atmosphereHueShift: 0.0,
  atmosphereBrightnessShift: 0.0,
  atmosphereSaturationShift: 0.0,
};

/** Default camera on startup (Nigeria overview). */
export const STARTUP_CAMERA = { lon: 8.6753, lat: 9.082, height: 2_800_000 };
