/**
 * Search addresses via Google Geocoding API (/api/google/geocode).
 * Returns null when GOOGLE_API_KEY is not configured server-side.
 * @param {string} query
 * @param {{ limit?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<Array<{ lon:number, lat:number, displayName:string }>|null>}
 */
export async function searchGoogleAddress(query, opts = {}) {
  const q = query.trim();
  if (q.length < 2) return [];

  const params = new URLSearchParams({
    q,
    limit: String(opts.limit ?? 5),
  });

  const res = await fetch(`/api/google/geocode?${params}`, {
    headers: { Accept: 'application/json' },
    signal: opts.signal,
  });

  if (res.status === 503) return null;
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `Google geocoder error (HTTP ${res.status})`);
  }

  return res.json();
}
