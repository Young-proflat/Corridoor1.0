import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { fetchWeather, weatherCodeLabel } from './weather.js';
import { applyBasemap, getActiveBasemapMode, isGoogleBasemapAvailable, parseBasemapError } from './basemap/manager.js';
import { searchAddress } from './geocode.js';
import { attachPlacesAutocomplete } from './geocode/places.js';
import { createGooglePoiLayer } from './map/googlePois.js';
import {
  CESIUM_TOKEN,
  DEFAULT_BASEMAP,
  GOOGLE_BASEMAP_MODE,
  HAS_GOOGLE_MAPS,
  OSRM_BASE,
} from './config.js';
import {
  createLiveNavigation,
  getCurrentPosition,
  isMobileDevice,
  locationEnvironmentWarning,
  locationStatusMessage,
} from './liveLocation.js';
import { fetchRoutes, fetchTable } from './routing.js';
import { createVoiceNavigator } from './FishAudio/voiceNav.js';
import { initMap } from './map/viewer.js';
import { createRouteDisplay } from './map/routeDisplay.js';
import { createNavigationController } from './navigation/controller.js';
import { $, setStatus } from './ui/dom.js';
import {
  compassLabel,
  debounce,
  fmtClock,
  fmtDistance,
  fmtDuration,
  fmtVisibility,
} from './ui/formatters.js';
import { createLogger, installGlobalErrorLogging, isDebugEnabled } from './ui/logger.js';

const log = createLogger('app');
installGlobalErrorLogging();
log.info('Booting Korridor', {
  mode: import.meta.env.MODE,
  osrm: OSRM_BASE,
  cesiumToken: CESIUM_TOKEN ? 'set' : 'MISSING',
  googleMaps: HAS_GOOGLE_MAPS ? `set (${GOOGLE_BASEMAP_MODE})` : 'not set',
  defaultBasemap: DEFAULT_BASEMAP,
  secureContext: window.isSecureContext,
  debug: isDebugEnabled(),
});

// ─── Map ─────────────────────────────────────────────────────────────────────
const {
  viewer,
  holdContinuousRender,
  applyWeather,
  getLastWeather,
  setLastWeather,
  useGooglePhotorealistic,
} = initMap({ setStatus });

const liveRef = { current: null };
const map = createRouteDisplay(viewer, { liveRef, useGooglePhotorealistic });

const picked = { origin: null, destination: null };
let liveOn = false;
/** Clickable Google Places icons on the Cesium layer (over Google basemap). */
let googlePois = null;

// Must run AFTER every module-level binding it touches (picked, googlePois, map)
// is declared — calling it earlier throws a TDZ ReferenceError that aborts the
// entire module and leaves every button unwired.
configureBasemapUi();

async function startLiveNav() {
  await liveRef.current.start();
  liveOn = true;
  $('liveNavBtn').classList.add('active');
  $('liveNavBtn').querySelector('span').textContent = 'Stop live navigation';
  $('liveInfo').hidden = false;
  showRouteNavHud();
}

function showRouteNavHud() {
  const routes = map.getActiveRoutes();
  const sel = routes[map.getSelectedIdx()];
  if (!sel) return;
  $('navProgress').hidden = false;
  $('navDistLeft').textContent = fmtDistance(sel.distance);
  $('navTimeLeft').textContent = fmtDuration(sel.duration);
  $('navEta').textContent = fmtClock(new Date(Date.now() + sel.duration * 1000));
  $('navFill').style.width = '0%';
  map.updateNextTurn(0);
}

function stopLiveNav() {
  liveRef.current?.stop();
  liveOn = false;
  $('liveNavBtn').classList.remove('active');
  $('liveNavBtn').querySelector('span').textContent = 'Live navigation';
}

/** Sync basemap dropdown with Google key availability. */
function configureBasemapUi() {
  const select = $('basemapSelect');
  select.value = DEFAULT_BASEMAP;

  const googleOn = isGoogleBasemapAvailable();
  for (const opt of select.querySelectorAll('option[value^="google-"]')) {
    opt.disabled = !googleOn;
    if (!googleOn && !opt.textContent.includes('VITE_GOOGLE')) {
      opt.textContent += ' (add VITE_GOOGLE_MAPS_KEY)';
    }
  }
  const poiRow = $('googlePoiRow');
  if (poiRow) poiRow.hidden = !googleOn;

  if (HAS_GOOGLE_MAPS) {
    log.info('Google basemap + Places geocoding + Cesium 3D enabled');
    setupGooglePlaces();
    setupGooglePoiLayer();
  }
}

function setupGooglePlaces() {
  const bind = (inputId, key) => {
    const input = $(inputId);
    if (!input) return;
    attachPlacesAutocomplete(input, key, (place) => {
      picked[key] = place;
      input.value = place.displayName;
      const list = $(key === 'origin' ? 'origin-list' : 'dest-list');
      if (list) list.hidden = true;
    });
  };
  bind('origin', 'origin');
  bind('destination', 'destination');
}

function setupGooglePoiLayer() {
  googlePois = createGooglePoiLayer(viewer, {
    onSelect(place) {
      picked.destination = place;
      $('destination').value = place.displayName;
      setStatus(`Selected ${place.displayName} — click Get Route to navigate.`, 'success');
    },
  });

  const poiSelect = $('googlePoiCategory');
  if (poiSelect) {
    poiSelect.addEventListener('change', () => {
      googlePois?.setCategory(poiSelect.value);
    });
  }
  const poiToggle = $('googlePoiToggle');
  if (poiToggle) {
    poiToggle.addEventListener('change', () => {
      googlePois?.setEnabled(poiToggle.checked);
    });
  }
}

function updateWeatherUI(w) {
  $('weatherTemp').textContent = w.temperature != null ? `${Math.round(w.temperature)}°C` : '—';
  $('weatherCond').textContent = weatherCodeLabel(w.weatherCode);
  $('weatherRain').textContent = `${(w.precipitation ?? 0).toFixed(1)} mm`;
  $('weatherClouds').textContent = `${Math.round(w.cloudCover ?? 0)}%`;
  $('weatherVis').textContent = fmtVisibility(w.visibility);
  $('weatherInfo').hidden = false;
}

const nav = createNavigationController({
  viewer,
  map,
  picked,
  holdContinuousRender,
  applyWeather,
  updateWeatherUI,
  getLastWeather,
  setLastWeather,
  getLiveOn: () => liveOn,
  setLiveOn: (v) => {
    liveOn = v;
  },
  startLiveNav,
});

// ─── Autocomplete ────────────────────────────────────────────────────────────
async function getSuggestions(query) {
  try {
    return await searchAddress(query, { limit: 5 });
  } catch {
    return [];
  }
}

function setupAutocomplete(inputId, listId, key) {
  const input = $(inputId);
  const list = $(listId);

  const refresh = debounce(async () => {
    const query = input.value.trim();
    const results = await getSuggestions(query);

    list.innerHTML = '';
    if (!results.length) {
      list.hidden = true;
      return;
    }

    results.forEach((r) => {
      const li = document.createElement('li');
      li.textContent = r.displayName;
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        input.value = r.displayName;
        picked[key] = r;
        list.hidden = true;
      });
      list.appendChild(li);
    });
    list.hidden = false;
  }, 600);

  input.addEventListener('input', () => {
    picked[key] = null;
    refresh();
  });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
}

setupAutocomplete('origin', 'origin-list', 'origin');
setupAutocomplete('destination', 'dest-list', 'destination');

$('swapBtn').addEventListener('click', () => {
  const tmp = $('origin').value;
  $('origin').value = $('destination').value;
  $('destination').value = tmp;
  [picked.origin, picked.destination] = [picked.destination, picked.origin];
});

$('weatherFx').addEventListener('change', () => {
  applyWeather(getLastWeather(), $('weatherFx').checked);
});

// ─── Route form ──────────────────────────────────────────────────────────────
$('routeForm').addEventListener('submit', async (e) => {
  e.preventDefault();

  const originQ = $('origin').value.trim();
  const destQ = $('destination').value.trim();

  if (!originQ || !destQ) {
    setStatus('Please enter both an origin and a destination.', 'error');
    return;
  }

  const btn = $('routeBtn');
  btn.disabled = true;

  try {
    await nav.runNavigation({
      originQ,
      destQ,
      usePickedOrigin: true,
      usePickedDest: true,
    });
  } catch (err) {
    setStatus(err.message, 'error');
    console.error('[Korridor]', err);
  } finally {
    btn.disabled = false;
  }
});

// ─── Mobile layout ───────────────────────────────────────────────────────────
const MOBILE_MQ = window.matchMedia('(max-width: 768px)');

function applyMobileLayout() {
  const mobile = MOBILE_MQ.matches;
  document.body.classList.toggle('mobile', mobile);
  const panel = $('panel');

  if (mobile) {
    panel.style.left = '';
    panel.style.top = '';
    panel.style.right = '';
    panel.style.bottom = '';
    if (!panel.dataset.mobileInit) {
      panel.classList.add('collapsed');
      panel.dataset.mobileInit = '1';
    }
  }

  if (viewer && !viewer.isDestroyed() && getActiveBasemapMode() !== 'google-js') {
    viewer.resize();
  }
}

applyMobileLayout();
MOBILE_MQ.addEventListener('change', applyMobileLayout);
window.addEventListener('orientationchange', () => setTimeout(applyMobileLayout, 150));

// ─── Draggable panel ─────────────────────────────────────────────────────────
function makeDraggable(panelId, handleSelector) {
  const panel = $(panelId);
  const handle = panel.querySelector(handleSelector);
  if (!handle) return;

  let dragging = false;
  let offsetX = 0;
  let offsetY = 0;

  const onStart = (clientX, clientY) => {
    if (MOBILE_MQ.matches) return;
    dragging = true;
    const rect = panel.getBoundingClientRect();
    offsetX = clientX - rect.left;
    offsetY = clientY - rect.top;
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    document.body.style.userSelect = 'none';
  };

  handle.addEventListener('mousedown', (e) => {
    if (MOBILE_MQ.matches) return;
    onStart(e.clientX, e.clientY);
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const maxX = window.innerWidth - panel.offsetWidth;
    const maxY = window.innerHeight - panel.offsetHeight;
    const x = Math.max(0, Math.min(e.clientX - offsetX, maxX));
    const y = Math.max(0, Math.min(e.clientY - offsetY, maxY));
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  });

  window.addEventListener('mouseup', () => {
    dragging = false;
    document.body.style.userSelect = '';
  });

  handle.addEventListener('click', (e) => {
    if (!MOBILE_MQ.matches) return;
    if (e.target.closest('#panelToggle')) return;
    panel.classList.toggle('collapsed');
  });
}

makeDraggable('panel', '.panel-header');

$('panelToggle').addEventListener('mousedown', (e) => e.stopPropagation());
$('panelToggle').addEventListener('click', (e) => {
  e.stopPropagation();
  $('panel').classList.toggle('collapsed');
});

// ─── Basemap & terrain ───────────────────────────────────────────────────────
async function setBasemap(id) {
  try {
    setStatus('Loading basemap…');
    const result = await applyBasemap(viewer, id);
    if (result.features === 'full') {
      setStatus('Full Google basemap (icons & labels) under Cesium 3D.', 'success');
      googlePois?.refresh();
    } else if (result.features === 'tiles') {
      setStatus('Google Map Tiles on Cesium globe.', 'success');
    } else {
      setStatus('');
    }
  } catch (err) {
    console.error('[Korridor] Basemap:', err);
    setStatus(parseBasemapError(err), 'error');
    try {
      await applyBasemap(viewer, 'osm');
      $('basemapSelect').value = 'osm';
    } catch {
      /* ignore */
    }
  }
}

$('basemapSelect').addEventListener('change', (e) => setBasemap(e.target.value));

// Google rejected the key (billing disabled / referrer / API not enabled):
// fall back to OSM so the globe never stays transparent over a dead underlay.
window.addEventListener('korridor:google-auth-failure', async () => {
  log.error(
    'Google Maps rejected the API key (billing disabled, referrer restriction, or API not enabled). Falling back to OpenStreetMap.'
  );
  googlePois?.setEnabled(false);
  const poiRow = $('googlePoiRow');
  if (poiRow) poiRow.hidden = true;
  const select = $('basemapSelect');
  for (const opt of select.querySelectorAll('option[value^="google-"]')) opt.disabled = true;
  select.value = 'osm';
  await setBasemap('osm');
  setStatus(
    'Google Maps key rejected (check billing in Google Cloud Console) — switched to OpenStreetMap.',
    'error'
  );
});

$('terrainToggle').addEventListener('change', (e) => {
  if (e.target.checked) {
    viewer.scene.setTerrain(Cesium.Terrain.fromWorldTerrain());
  } else {
    viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
  }
});

// ─── Mode tabs ───────────────────────────────────────────────────────────────
document.querySelectorAll('.mode-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const mode = tab.dataset.mode;
    document.querySelectorAll('.mode-tab').forEach((t) =>
      t.classList.toggle('active', t === tab)
    );
    $('mode-route').hidden = mode !== 'route';
    $('mode-nearest').hidden = mode !== 'nearest';
  });
});

// ─── Nearest-of-many matrix ──────────────────────────────────────────────────
$('matrixForm').addEventListener('submit', async (e) => {
  e.preventDefault();

  const originQ = $('matrixOrigin').value.trim();
  const destLines = $('matrixDests').value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!originQ || destLines.length === 0) {
    setStatus('Enter an origin and at least one destination candidate.', 'error');
    return;
  }

  const btn = $('matrixBtn');
  btn.disabled = true;
  $('matrixResults').hidden = true;
  map.clearMap();

  try {
    setStatus('Locating origin…');
    const origin = await nav.geocodeAddress(originQ);
    if (!origin) throw new Error(`Could not find origin "${originQ}".`);

    setStatus(`Locating ${destLines.length} destinations…`);
    const geocoded = await Promise.all(
      destLines.map(async (q) => {
        const p = await nav.geocodeAddress(q);
        return p ? { ...p, query: q } : null;
      })
    );
    const destinations = geocoded.filter(Boolean);
    if (destinations.length === 0) throw new Error('None of the destinations could be located.');

    setStatus('Computing travel-time matrix…');
    const ranked = await fetchTable(origin, destinations);
    if (ranked.length === 0) throw new Error('No reachable destinations from this origin.');

    map.addPin(origin.lon, origin.lat, Cesium.Color.fromCssColorString('#22c55e'), 'Origin');
    ranked.forEach((d, i) => {
      const color = i === 0 ? '#3b82f6' : '#ef4444';
      map.addPin(d.lon, d.lat, Cesium.Color.fromCssColorString(color), `${i + 1}`);
    });

    const list = $('matrixResults');
    list.innerHTML = '';
    ranked.forEach((d, i) => {
      const li = document.createElement('li');
      li.className = i === 0 ? 'nearest' : '';
      li.innerHTML =
        `<span class="rank">${i + 1}</span>` +
        `<span class="mname">${d.displayName ?? d.query}</span>` +
        `<span class="mtime">${fmtDuration(d.duration)}</span>` +
        `<span class="mdist">${fmtDistance(d.distance ?? 0)}</span>`;
      list.appendChild(li);
    });
    list.hidden = false;

    setStatus(`Nearest: ${ranked[0].displayName ?? ranked[0].query}`, 'success');
    await map.fitView(holdContinuousRender);
  } catch (err) {
    setStatus(err.message, 'error');
    console.error('[Korridor]', err);
  } finally {
    btn.disabled = false;
  }
});

// ─── Live navigation ───────────────────────────────────────────────────────────
function updateLiveUI(s) {
  $('liveInfo').hidden = false;
  const lat = s.rawLat ?? s.lat;
  const lon = s.rawLon ?? s.lon;
  $('liveCoords').textContent =
    lat != null && lon != null ? `${lat.toFixed(5)}, ${lon.toFixed(5)}` : '—';
  const kmh = s.speed != null && !Number.isNaN(s.speed) ? s.speed * 3.6 : null;
  $('liveSpeed').textContent = kmh != null ? `${kmh.toFixed(0)} km/h` : '—';
  $('liveHeading').textContent =
    s.heading != null ? `${Math.round(s.heading)}° ${compassLabel(s.heading)}` : '—';
  $('liveAcc').textContent = s.accuracy != null ? `±${Math.round(s.accuracy)} m` : '—';

  if (s.remaining != null && s.totalRoute) {
    $('navProgress').hidden = false;
    const routes = map.getActiveRoutes();
    const sel = routes[map.getSelectedIdx()];
    const frac = s.totalRoute > 0 ? 1 - s.remaining / s.totalRoute : 0;
    const timeLeft =
      sel?.duration != null
        ? sel.duration * (s.remaining / s.totalRoute)
        : kmh && kmh > 1
          ? s.remaining / (s.speed || 1)
          : null;
    $('navDistLeft').textContent = fmtDistance(s.remaining);
    $('navTimeLeft').textContent = timeLeft != null ? fmtDuration(timeLeft) : '—';
    $('navEta').textContent =
      timeLeft != null ? fmtClock(new Date(Date.now() + timeLeft * 1000)) : '—';
    $('navFill').style.width = `${Math.max(0, Math.min(100, frac * 100)).toFixed(0)}%`;
    map.updateNextTurn(s.distanceAlong);
  }
}

let rerouteInFlight = false;
liveRef.current = createLiveNavigation(viewer, {
  holdRender: holdContinuousRender,
  onUpdate: updateLiveUI,
  onOffRoute: async ({ lon, lat }) => {
    const navDest = map.getNavDest();
    if (!navDest || rerouteInFlight) return;
    rerouteInFlight = true;
    setStatus('Off route — recalculating…');
    try {
      const routes = await fetchRoutes({ lon, lat }, navDest, {
        alternatives: 0,
        overview: 'full',
      });
      map.applyRoutes(routes, { lon, lat, displayName: 'Current location' }, navDest);
      showRouteNavHud();
      setStatus('Route recalculated.', 'success');
    } catch (err) {
      log.error('Reroute failed:', err);
      setStatus('Could not recalculate route.', 'error');
    } finally {
      rerouteInFlight = false;
    }
  },
});

$('turnsToggle').addEventListener('click', () => {
  const ol = $('turnList');
  ol.hidden = !ol.hidden;
});

$('useLocationBtn').addEventListener('click', async () => {
  const btn = $('useLocationBtn');
  btn.disabled = true;
  try {
    const envWarn = locationEnvironmentWarning();
    setStatus(
      envWarn ??
      (isMobileDevice()
        ? 'Getting your location… allow Precise location; GPS may take up to 45 s outdoors.'
        : 'Getting your location… (allow GPS; may take a few seconds)')
    );

    const applyFix = (p) => {
      const acc = Math.round(p.accuracy ?? 0);
      picked.origin = {
        lon: p.lon,
        lat: p.lat,
        displayName: 'My location',
        fromGps: true,
        accuracy: p.accuracy,
      };
      $('origin').value = `My location (±${acc} m)`;
      map.showMyLocationPreview(p.lon, p.lat, p.accuracy, holdContinuousRender);
      const msg = locationStatusMessage(p);
      setStatus(msg.text, msg.type);
    };

    const p = await getCurrentPosition({ onRefined: (better) => applyFix(better) });
    applyFix(p);
  } catch (err) {
    setStatus(err.message, 'error');
    console.error('[Korridor]', err);
  } finally {
    btn.disabled = false;
  }
});

$('liveNavBtn').addEventListener('click', async () => {
  const btn = $('liveNavBtn');

  if (liveOn) {
    stopLiveNav();
    setStatus('Live navigation stopped.');
    return;
  }

  btn.disabled = true;
  try {
    setStatus('Starting live navigation…');
    await startLiveNav();
    setStatus('Live navigation on — the globe turns with your heading.', 'success');
  } catch (err) {
    setStatus(err.message, 'error');
    console.error('[Korridor]', err);
  } finally {
    btn.disabled = false;
  }
});

// ─── Voice navigation ────────────────────────────────────────────────────────
let voiceOn = false;

function updateVoiceTranscript(text, isFinal) {
  const el = $('voiceTranscript');
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    el.classList.remove('final');
    return;
  }
  el.hidden = false;
  el.textContent = isFinal ? `"${text}"` : `…${text}`;
  el.classList.toggle('final', isFinal);
}

const voiceNav = createVoiceNavigator({
  onStatus: setStatus,
  onTranscript: updateVoiceTranscript,
  onListeningChange(active) {
    voiceOn = active;
    const btn = $('voiceNavBtn');
    btn.classList.toggle('active', active);
    btn.querySelector('span').textContent = active ? 'Stop listening' : 'Voice navigate';
  },
  onRoute: async (intent) => {
    let originQ = intent.origin;
    if (!originQ) {
      originQ = picked.origin ? null : 'gps';
    } else if (originQ !== 'gps') {
      picked.origin = null;
      $('origin').value = originQ;
    }
    await nav.runNavigation({
      originQ,
      destQ: intent.destination,
      usePickedOrigin: !intent.origin,
      startLiveNav: !!(intent.startLiveNav || intent.urgency === 'emergency'),
    });
  },
  onEmergency: async (intent) => {
    await nav.runEmergencyNavigation(intent);
  },
  onLiveNav: async () => {
    if (liveOn) {
      setStatus('Live navigation is already on.', 'success');
      return;
    }
    await startLiveNav();
    setStatus('Live navigation on — the globe turns with your heading.', 'success');
  },
  onStopLiveNav: () => {
    if (!liveOn) return;
    stopLiveNav();
  },
});

$('voiceNavBtn').addEventListener('click', async () => {
  const btn = $('voiceNavBtn');

  if (voiceOn) {
    voiceNav.stop();
    setStatus('Voice listening stopped.');
    return;
  }

  btn.disabled = true;
  try {
    setStatus('Starting voice navigation… allow microphone access.');
    await voiceNav.start();
    setStatus(
      'Listening — try "Navigate to Victoria Island", "From Ikeja to Lekki", or "Emergency nearest hospital".',
      'success'
    );
  } catch (err) {
    setStatus(err.message, 'error');
    console.error('[Korridor]', err);
  } finally {
    btn.disabled = false;
  }
});
