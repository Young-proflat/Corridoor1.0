import { geocodeBest, searchPoiCandidates } from '../geocode.js';
import { fetchRoutes, fetchTable } from '../routing.js';
import { getCurrentPosition } from '../liveLocation.js';
import { fetchWeather } from '../weather.js';
import { POI_LABELS } from '../FishAudio/intents.js';
import { notFoundMsg, fmtDuration } from '../ui/formatters.js';
import { $, setStatus } from '../ui/dom.js';

/**
 * Shared route + emergency navigation logic (form, voice, re-route).
 */
export function createNavigationController({
  viewer,
  map,
  picked,
  holdContinuousRender,
  applyWeather,
  updateWeatherUI,
  getLastWeather,
  setLastWeather,
  getLiveOn,
  setLiveOn,
  startLiveNav,
}) {
  async function geocodeAddress(query) {
    return geocodeBest(query);
  }

  async function finishRoute(origin, dest, routes, { startLiveNav: autoLive = false } = {}) {
    map.applyRoutes(routes, origin, dest);

    const approx = origin.approximate || dest.approximate;
    setStatus(
      approx
        ? 'Exact address not found — routed to the nearest known area.'
        : routes.length > 1
        ? `Found ${routes.length} routes — fastest selected.`
        : 'Route found!',
      approx ? 'error' : 'success'
    );

    await map.fitView(holdContinuousRender);

    try {
      const weather = await fetchWeather(dest.lat, dest.lon);
      setLastWeather(weather);
      updateWeatherUI(weather);
      applyWeather(weather, $('weatherFx').checked);
    } catch (wErr) {
      console.warn('[Korridor] Weather unavailable:', wErr);
    }

    if (autoLive && !getLiveOn()) {
      await startLiveNav();
      setStatus('Live navigation on — the globe turns with your heading.', 'success');
    }
  }

  async function runNavigation(opts) {
    const {
      destQ,
      usePickedOrigin = true,
      usePickedDest = false,
      startLiveNav: autoLive = false,
    } = opts;
    let originQ = opts.originQ;

    $('routeInfo').hidden = true;
    $('weatherInfo').hidden = true;
    map.clearMap();

    setStatus('Locating origin…');
    let origin = usePickedOrigin ? picked.origin : null;

    if (originQ === 'gps' || /^my location/i.test(String(originQ ?? '').trim())) {
      const p = await getCurrentPosition();
      origin = {
        lon: p.lon,
        lat: p.lat,
        displayName: 'My location',
        fromGps: true,
        accuracy: p.accuracy,
      };
      picked.origin = origin;
      $('origin').value = `My location (±${Math.round(p.accuracy ?? 0)} m)`;
      map.showMyLocationPreview(p.lon, p.lat, p.accuracy, holdContinuousRender);
    } else if (!origin) {
      if (!originQ) {
        throw new Error('No origin set — say "from my location to …" or use "Use my location".');
      }
      if (/^my location/i.test(originQ.trim())) {
        throw new Error(
          'Your GPS origin was cleared — click "Use my location" again (don\'t edit the origin field after setting it).'
        );
      }
      origin = await geocodeAddress(originQ);
    }
    if (!origin) throw new Error(notFoundMsg(originQ ?? ''));

    setStatus('Locating destination…');
    if (!usePickedDest) picked.destination = null;
    $('destination').value = destQ;
    const dest =
      usePickedDest && picked.destination
        ? picked.destination
        : await geocodeAddress(destQ);
    if (!dest) throw new Error(notFoundMsg(destQ));

    setStatus('Calculating routes…');
    const routes = await fetchRoutes(origin, dest);
    await finishRoute(origin, dest, routes, { startLiveNav: autoLive });
  }

  async function runEmergencyNavigation(intent) {
    const poiType = intent.poiType ?? 'hospital';
    const poiLabel = POI_LABELS[poiType] ?? poiType;

    $('routeInfo').hidden = true;
    $('weatherInfo').hidden = true;
    map.clearMap();

    setStatus('Emergency — getting your location…', 'error');
    const p = await getCurrentPosition();
    const origin = {
      lon: p.lon,
      lat: p.lat,
      displayName: 'My location',
      fromGps: true,
      accuracy: p.accuracy,
    };
    picked.origin = origin;
    picked.destination = null;
    $('origin').value = `My location (±${Math.round(p.accuracy ?? 0)} m)`;
    $('destination').value = `Nearest ${poiLabel}`;
    map.showMyLocationPreview(p.lon, p.lat, p.accuracy, holdContinuousRender);

    setStatus(`Searching for nearby ${poiLabel} facilities…`, 'error');
    const candidates = await searchPoiCandidates(poiType, {
      center: { lon: origin.lon, lat: origin.lat },
    });
    if (!candidates.length) {
      throw new Error(`Could not find any ${poiLabel} locations. Try speaking a specific address.`);
    }

    setStatus(`Ranking ${candidates.length} facilities by drive time…`, 'error');
    const ranked = await fetchTable(origin, candidates);
    if (!ranked.length) {
      throw new Error(`No reachable ${poiLabel} found from your location.`);
    }

    const nearest = ranked[0];
    $('destination').value = nearest.displayName ?? nearest.query ?? `Nearest ${poiLabel}`;

    setStatus('Calculating emergency route…', 'error');
    const routes = await fetchRoutes(origin, nearest);
    await finishRoute(origin, nearest, routes, { startLiveNav: true });

    setStatus(
      `Emergency route to nearest ${poiLabel}: ${nearest.displayName ?? nearest.query} (${fmtDuration(nearest.duration)} away)`,
      'success'
    );
  }

  return { runNavigation, runEmergencyNavigation, geocodeAddress };
}
