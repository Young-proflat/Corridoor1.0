// ─── Routing: alternatives, turn-by-turn, distance helpers ───────────────────
import { OSRM_BASE, ROUTE_ALTERNATIVES, ROUTE_OVERVIEW } from './config.js';
import { createLogger } from './ui/logger.js';

const log = createLogger('routing');

/**
 * Fetch driving route(s) between two points.
 * @param {{lon:number,lat:number}} origin
 * @param {{lon:number,lat:number}} dest
 * @param {{ alternatives?: number, overview?: string, steps?: boolean }} [opts]
 */
export async function fetchRoutes(origin, dest, opts = {}) {
  const alternatives = opts.alternatives ?? ROUTE_ALTERNATIVES;
  const overview = opts.overview ?? ROUTE_OVERVIEW;
  const steps = opts.steps !== false;

  const coords = `${origin.lon},${origin.lat};${dest.lon},${dest.lat}`;
  const altParam = alternatives > 0 ? `alternatives=${alternatives}&` : '';
  const url =
    `${OSRM_BASE}/route/v1/driving/${coords}` +
    `?${altParam}overview=${overview}&geometries=geojson&steps=${steps}&annotations=false`;

  let res;
  const t0 = performance.now();
  log.info('route request', { from: origin, to: dest, url });
  try {
    res = await fetch(url);
  } catch (err) {
    log.error('route fetch failed (is OSRM running?)', url, err);
    throw new Error('Routing service unavailable — check your connection and try again.');
  }

  let data;
  try {
    data = await res.json();
  } catch {
    log.error('route response not JSON', res.status, url);
    throw new Error('Routing service returned an invalid response. Please try again.');
  }
  log.info(
    `route response HTTP ${res.status} code=${data.code} routes=${data.routes?.length ?? 0} in ${Math.round(performance.now() - t0)} ms`
  );

  if (!data.routes?.length) {
    const code = data.code ?? 'Unknown';
    if (code === 'NoRoute')
      throw new Error('No driving route found between these two points.');
    if (code === 'NoSegment')
      throw new Error('A location could not snap to a road — try a more specific address.');
    throw new Error(`Routing failed (${code}): ${data.message ?? 'No details available'}`);
  }

  return [...data.routes].sort((a, b) => a.duration - b.duration);
}

/** Flatten a route's legs→steps into a single turn-by-turn instruction list. */
export function flattenSteps(route) {
  const out = [];
  for (const leg of route.legs ?? []) {
    for (const step of leg.steps ?? []) {
      // Skip the zero-distance "arrive" sub-steps between legs except the last.
      out.push({
        text: maneuverText(step),
        distance: step.distance,
        location: step.maneuver?.location, // [lon, lat]
        type: step.maneuver?.type,
      });
    }
  }
  return out;
}

/** Human-readable instruction for an OSRM step. */
export function maneuverText(step) {
  const m = step.maneuver ?? {};
  const road = step.name ? ` onto ${step.name}` : '';
  const onRoad = step.name ? ` on ${step.name}` : '';
  const mod = m.modifier ? ` ${m.modifier}` : '';
  switch (m.type) {
    case 'depart':
      return `Head${m.modifier ? ' ' + m.modifier : ''}${onRoad}`;
    case 'arrive':
      return 'Arrive at your destination';
    case 'turn':
      return `Turn${mod}${road}`;
    case 'new name':
      return `Continue${onRoad}`;
    case 'continue':
      return `Continue${mod}${onRoad}`;
    case 'merge':
      return `Merge${mod}${road}`;
    case 'on ramp':
      return `Take the ramp${mod}${road}`;
    case 'off ramp':
      return `Take the exit${mod}${road}`;
    case 'fork':
      return `Keep${mod}${road}`;
    case 'end of road':
      return `Turn${mod}${road}`;
    case 'roundabout':
    case 'rotary':
      return `Enter the roundabout${m.exit ? `, take exit ${m.exit}` : ''}${road}`;
    case 'roundabout turn':
      return `At the roundabout, turn${mod}${road}`;
    default:
      return `${m.type ?? 'Continue'}${mod}${road}`.trim();
  }
}

/** Great-circle distance between two [lon,lat] points, in metres. */
export function haversine(a, b) {
  const R = 6371000;
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLon = ((b[0] - a[0]) * Math.PI) / 180;
  const lat1 = (a[1] * Math.PI) / 180;
  const lat2 = (b[1] * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Cumulative distance (m) at each vertex of a [[lon,lat],…] polyline.
 * @returns {{ cum: number[], total: number }}
 */
export function cumulativeDistances(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) {
    cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
  }
  return { cum, total: cum[cum.length - 1] ?? 0 };
}

/**
 * Travel-time matrix: one origin → many destinations, sorted nearest-first.
 * @param {{lon:number,lat:number,displayName?:string}} origin
 * @param {Array<{lon:number,lat:number,displayName?:string}>} destinations
 */
export async function fetchTable(origin, destinations) {
  const all = [origin, ...destinations];
  const coords = all.map((p) => `${p.lon},${p.lat}`).join(';');
  const url =
    `${OSRM_BASE}/table/v1/driving/${coords}?sources=0&annotations=duration,distance`;

  let res;
  log.info(`table request: 1 origin → ${destinations.length} destinations`);
  try {
    res = await fetch(url);
  } catch (err) {
    log.error('table fetch failed (is OSRM running?)', url, err);
    throw new Error('Routing service unavailable — check your connection and try again.');
  }

  const data = await res.json();
  log.info(`table response HTTP ${res.status} code=${data.code}`);

  if (data.code !== 'Ok' || !data.durations?.length) {
    throw new Error(`Routing matrix error (${data.code ?? 'Unknown'}): ${data.message ?? ''}`);
  }

  const durations = data.durations[0];
  const distances = data.distances?.[0] ?? [];

  return destinations
    .map((d, i) => ({
      ...d,
      duration: durations[i + 1],
      distance: distances[i + 1],
    }))
    .filter((d) => d.duration != null)
    .sort((a, b) => a.duration - b.duration);
}
