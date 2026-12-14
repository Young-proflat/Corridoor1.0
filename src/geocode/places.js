import { GOOGLE_MAPS_KEY } from '../config.js';
import { loadGoogleMapsApi, getGoogleMap } from '../basemap/googleJs.js';

/** @type {Map<string, google.maps.places.Autocomplete>} */
const autocompletes = new Map();

/** @type {google.maps.places.AutocompleteService|null} */
let autocompleteService = null;
/** @type {google.maps.places.PlacesService|null} */
let placesService = null;
/** Hidden div host for PlacesService when map is not ready. */
let placesHost = null;

async function ensurePlaces() {
  if (!GOOGLE_MAPS_KEY) throw new Error('Google Maps key not configured');
  await loadGoogleMapsApi();

  if (!autocompleteService) {
    autocompleteService = new google.maps.places.AutocompleteService();
  }
  if (!placesService) {
    const map = getGoogleMap();
    if (map) {
      placesService = new google.maps.places.PlacesService(map);
    } else {
      if (!placesHost) {
        placesHost = document.createElement('div');
        placesHost.setAttribute('hidden', '');
        document.body.appendChild(placesHost);
      }
      placesService = new google.maps.places.PlacesService(placesHost);
    }
  }
  return { autocompleteService, placesService };
}

/**
 * Attach Google Places Autocomplete widget to an address input.
 * @param {HTMLInputElement} input
 * @param {'origin'|'destination'} key
 * @param {(place: { lon:number, lat:number, displayName:string, placeId?:string }) => void} onPick
 */
export async function attachPlacesAutocomplete(input, key, onPick) {
  if (!GOOGLE_MAPS_KEY || autocompletes.has(key)) return;

  try {
    await loadGoogleMapsApi();
  } catch (err) {
    console.warn('[Korridor] Places Autocomplete unavailable:', err.message);
    return;
  }

  const ac = new google.maps.places.Autocomplete(input, {
    componentRestrictions: { country: 'ng' },
    fields: ['formatted_address', 'geometry', 'name', 'place_id'],
  });

  ac.addListener('place_changed', () => {
    const place = ac.getPlace();
    const loc = place.geometry?.location;
    if (!loc) return;
    onPick({
      lon: loc.lng(),
      lat: loc.lat(),
      displayName: place.formatted_address ?? place.name ?? input.value,
      placeId: place.place_id,
    });
  });

  autocompletes.set(key, ac);
}

/**
 * Google Places Autocomplete predictions → resolved coordinates (Nigeria-biased).
 * Used by the custom suggestion list for full geocoding without Nominatim throttle.
 * @returns {Promise<Array<{ lon:number, lat:number, displayName:string, placeId?:string }>>}
 */
export async function searchPlacesAutocomplete(query, opts = {}) {
  const q = query.trim();
  if (q.length < 2) return [];

  try {
    const { autocompleteService: ac, placesService: ps } = await ensurePlaces();
    const predictions = await new Promise((resolve) => {
      ac.getPlacePredictions(
        {
          input: q,
          componentRestrictions: { country: 'ng' },
        },
        (results, status) => {
          if (status !== google.maps.places.PlacesServiceStatus.OK || !results) {
            resolve([]);
            return;
          }
          resolve(results.slice(0, opts.limit ?? 5));
        }
      );
    });

    const details = await Promise.all(
      predictions.map(
        (p) =>
          new Promise((resolve) => {
            ps.getDetails(
              {
                placeId: p.place_id,
                fields: ['formatted_address', 'geometry', 'name', 'place_id'],
              },
              (place, status) => {
                if (
                  status !== google.maps.places.PlacesServiceStatus.OK ||
                  !place?.geometry?.location
                ) {
                  resolve(null);
                  return;
                }
                resolve({
                  lon: place.geometry.location.lng(),
                  lat: place.geometry.location.lat(),
                  displayName: place.formatted_address ?? place.name ?? p.description,
                  placeId: place.place_id ?? p.place_id,
                });
              }
            );
          })
      )
    );

    return details.filter(Boolean);
  } catch (err) {
    console.warn('[Korridor] Places autocomplete search failed:', err.message);
    return [];
  }
}

const NEARBY_TYPES = {
  hospital: ['hospital'],
  pharmacy: ['pharmacy'],
  police: ['police'],
  restaurant: ['restaurant'],
  bank: ['bank'],
  gas_station: ['gas_station'],
};

/**
 * Nearby Search around a center (for map POI icons / emergency candidates).
 * @param {{ lon:number, lat:number }} center
 * @param {{ type?: string, radiusM?: number, limit?: number }} [opts]
 */
export async function searchNearbyPlaces(center, opts = {}) {
  const type = opts.type ?? 'hospital';
  const radius = opts.radiusM ?? 5000;
  const limit = opts.limit ?? 12;
  const types = NEARBY_TYPES[type] ?? [type];

  try {
    const { placesService: ps } = await ensurePlaces();
    const location = new google.maps.LatLng(center.lat, center.lon);

    const results = await new Promise((resolve) => {
      ps.nearbySearch(
        {
          location,
          radius,
          type: types[0],
        },
        (places, status) => {
          if (status !== google.maps.places.PlacesServiceStatus.OK || !places) {
            resolve([]);
            return;
          }
          resolve(places);
        }
      );
    });

    return results.slice(0, limit).map((p) => ({
      lon: p.geometry.location.lng(),
      lat: p.geometry.location.lat(),
      displayName: p.name ?? p.vicinity ?? 'Place',
      placeId: p.place_id,
      types: p.types ?? [],
      icon: p.icon,
      rating: p.rating,
      query: type,
    }));
  } catch (err) {
    console.warn('[Korridor] Nearby Search failed:', err.message);
    return [];
  }
}
