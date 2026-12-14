// ─── Geocoding: Google Places → Geocoding API → Nominatim ─────────────────────
import { searchGoogleAddress } from './geocode/google.js';
import { searchNearbyPlaces, searchPlacesAutocomplete } from './geocode/places.js';
import { isGoogleAuthFailed } from './basemap/googleJs.js';
import { HAS_GOOGLE_MAPS } from './config.js';
import { createLogger } from './ui/logger.js';

const log = createLogger('geocode');

// Free OpenStreetMap / Nominatim — used when Google is unavailable or returns nothing.
const NOMINATIM = '/nominatim/search';

// Nominatim allows at most ~1 request/second. Serialize calls and space them out
// so bursty autocomplete typing never trips the rate limiter (HTTP 429).
const MIN_INTERVAL_MS = 1100;
let throttleChain = Promise.resolve();
let lastRequestTs = 0;
function throttle() {
  throttleChain = throttleChain.then(async () => {
    const wait = MIN_INTERVAL_MS - (Date.now() - lastRequestTs);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequestTs = Date.now();
  });
  return throttleChain;
}

/**
 * Search an address with full Google geocoding stack:
 *  1) Places Autocomplete + Place Details (best for Nigeria names / businesses)
 *  2) Geocoding REST API (dev proxy)
 *  3) Nominatim fallback
 * @param {string} query
 * @param {{ limit?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<Array<{ lon:number, lat:number, displayName:string, placeId?:string }>>}
 */
export async function searchAddress(query, opts = {}) {
  const q = query.trim();
  if (q.length < 2) return [];

  if (HAS_GOOGLE_MAPS && !isGoogleAuthFailed()) {
    try {
      const places = await searchPlacesAutocomplete(q, opts);
      if (places.length) {
        log.debug(`"${q}" → Google Places (${places.length})`);
        return places;
      }
    } catch (err) {
      log.warn('Places geocode failed:', err.message);
    }

    try {
      const google = await searchGoogleAddress(q, opts);
      if (google?.length) {
        log.debug(`"${q}" → Google Geocoding API (${google.length})`);
        return google;
      }
    } catch (err) {
      log.warn('Google Geocoding API failed:', err.message);
    }
  }

  const osm = await searchNominatim(q, opts);
  log.debug(`"${q}" → Nominatim (${osm.length})`);
  return osm;
}

async function searchNominatim(query, opts = {}) {
  const params = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    addressdetails: '1',
    limit: String(opts.limit ?? 5),
    countrycodes: 'ng',
  });

  await throttle();

  const res = await fetch(`${NOMINATIM}?${params}`, {
    headers: { Accept: 'application/json' },
    signal: opts.signal,
  });
  if (res.status === 429) {
    throw new Error('Geocoder is rate-limited — wait a moment and try again.');
  }
  if (!res.ok) throw new Error(`Geocoder error (HTTP ${res.status})`);

  const rows = await res.json();
  return rows.map((r) => ({
    lon: Number(r.lon),
    lat: Number(r.lat),
    displayName: r.display_name,
  }));
}

/**
 * Build progressively broader query variants for a hard-to-find address.
 * e.g. "3 dorcas close off oke-agbo road ilogbo ajangbadi ojo lagos state"
 *   → drops house number, falls back to the road after "off", then to the
 *     trailing locality tokens (…ajangbadi ojo lagos).
 * Capped to 4 to respect Nominatim's rate limit.
 */
export function queryVariants(query) {
  const q = query.trim().replace(/\s+/g, ' ');
  const variants = [q];

  // 1) Strip a leading house number ("3 dorcas…" → "dorcas…").
  const noNum = q.replace(/^\s*\d+[a-z]?\s+/i, '');
  if (noNum !== q) variants.push(noNum);

  // 2) Everything after the last "off " (the larger named road / area).
  const offIdx = q.toLowerCase().lastIndexOf(' off ');
  if (offIdx >= 0) variants.push(q.slice(offIdx + 5).trim());

  // 3) Trailing locality tokens, progressively broader.
  const tokens = noNum.split(' ');
  for (const keep of [4, 3, 2]) {
    if (tokens.length > keep) variants.push(tokens.slice(-keep).join(' '));
  }

  return [...new Set(variants)].slice(0, 4);
}

/**
 * Geocode with fallback: tries the full address, then broader variants until
 * one resolves. Returns the best point, flagged `approximate` if a broader
 * variant had to be used.
 * @returns {Promise<({lon:number,lat:number,displayName:string,approximate:boolean})|null>}
 */
export async function geocodeBest(query) {
  const variants = queryVariants(query);
  for (let i = 0; i < variants.length; i++) {
    const res = await searchAddress(variants[i], { limit: 1 });
    if (res.length) {
      log.info(`geocodeBest("${query}") →`, res[0].displayName, i > 0 ? `(approx via "${variants[i]}")` : '');
      return { ...res[0], approximate: i > 0 };
    }
  }
  log.warn(`geocodeBest("${query}") → no result after ${variants.length} variants`);
  return null;
}

/** Nominatim search terms per POI category (Nigeria-biased via searchAddress). */
const POI_SEARCH_TERMS = {
  hospital: ['hospital', 'clinic', 'medical centre'],
  pharmacy: ['pharmacy', 'chemist'],
  police: ['police station'],
};

/**
 * Find multiple POI candidates for nearest-of-many routing (e.g. emergency).
 * Prefers Google Places Nearby when a center is known; otherwise text search.
 * @param {'hospital'|'pharmacy'|'police'|string} poiType
 * @param {{ limit?: number, center?: { lon:number, lat:number } }} [opts]
 */
export async function searchPoiCandidates(poiType, opts = {}) {
  const limit = opts.limit ?? 6;
  const seen = new Set();
  const out = [];

  if (HAS_GOOGLE_MAPS && opts.center && !isGoogleAuthFailed()) {
    try {
      const nearby = await searchNearbyPlaces(opts.center, {
        type: poiType,
        radiusM: 12_000,
        limit: limit + 2,
      });
      for (const r of nearby) {
        const key = `${r.lon.toFixed(4)},${r.lat.toFixed(4)}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(r);
        }
      }
      if (out.length) return out.slice(0, limit + 2);
    } catch (err) {
      log.warn('Nearby POI search failed:', err.message);
    }
  }

  const terms = POI_SEARCH_TERMS[poiType] ?? [poiType];
  for (const term of terms) {
    const perTerm = Math.max(2, Math.ceil(limit / terms.length));
    const results = await searchAddress(`${term} Nigeria`, { limit: perTerm });
    for (const r of results) {
      const key = `${r.lon.toFixed(4)},${r.lat.toFixed(4)}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ ...r, query: term });
      }
    }
  }

  return out.slice(0, limit + 2);
}
