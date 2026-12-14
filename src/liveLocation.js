import * as Cesium from 'cesium';
import { cumulativeDistances, haversine } from './routing.js';
import { getActiveBasemapMode } from './basemap/manager.js';
import { getGoogleMap } from './basemap/googleJs.js';
import { createLogger } from './ui/logger.js';

const log = createLogger('location');

// ─── Live location + compass heading navigation ──────────────────────────────
// Uses the browser Geolocation API — navigator.geolocation.watchPosition streams
// GPS fixes continuously from the device (same real-time idea as WebSocket, but
// the browser talks directly to the GPS/Wi‑Fi chip; WebSocket would not improve
// precision). DeviceOrientation API supplies compass heading.
//
// Notes:
//  • Secure context required (HTTPS or localhost) for high-accuracy GPS.
//  • iOS 13+ requires a user gesture + DeviceOrientationEvent.requestPermission().
//  • Desktops usually have no compass and only coarse (IP) location.
//  • The blue puck always shows your actual GPS lat/lon. Route snapping is used
//    only for progress/ETA along the road — not to move the puck off your fix.

/** Phone/tablet — gets longer GPS warm-up and looser accuracy targets. */
export function isMobileDevice() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

/** Geolocation timing/quality thresholds tuned per device class. */
function geoProfile() {
  const mobile = isMobileDevice();
  return {
    timeoutMs: mobile ? 45000 : 20000,
    targetAccuracyM: mobile ? 100 : 40,
    maxRejectM: mobile ? 2000 : 500,
    goodAccuracyM: mobile ? 100 : 65,
    moderateAccuracyM: mobile ? 500 : 150,
  };
}

/**
 * Warn early when the page is not a secure context (HTTP on a LAN IP).
 * Browsers allow geolocation but usually only return coarse network fixes.
 */
export function locationEnvironmentWarning() {
  if (window.isSecureContext) return null;
  if (isMobileDevice()) {
    return (
      'Opened over HTTP — GPS may be coarse (±500 m). The app still works; ' +
      'for precise phone GPS use HTTPS in production or a tunnel (e.g. ngrok).'
    );
  }
  return null;
}

/**
 * User-facing status after a location fix (device-aware wording).
 * @param {{ lon:number, lat:number, accuracy?:number }} point
 */
export function locationStatusMessage(point) {
  const acc = Math.round(point.accuracy ?? 0);
  const coords = `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
  const { goodAccuracyM, moderateAccuracyM } = geoProfile();

  if (acc <= goodAccuracyM) {
    return {
      type: 'success',
      text: `Your location is set at ${coords} (±${acc} m). Verify the blue pin on the map before routing.`,
    };
  }
  if (acc <= moderateAccuracyM) {
    if (isMobileDevice()) {
      return {
        type: 'success',
        text:
          `Location set at ${coords} (±${acc} m). ` +
          'For sharper GPS, step outdoors and enable "Precise location" in phone settings. ' +
          'Verify the blue pin on the map.',
      };
    }
    return {
      type: 'error',
      text:
        `Location set at ${coords} (±${acc} m), but that is coarse — ` +
        'laptops use Wi‑Fi/IP, not GPS. Check the blue pin on the map.',
    };
  }
  return {
    type: 'error',
    text:
      `Location set at ${coords} (±${acc} m) with low precision. ` +
      (isMobileDevice()
        ? 'Enable Precise location, use HTTPS, and try again outdoors.'
        : 'Enable Windows Location Services or use a phone with GPS over HTTPS.'),
  };
}

function geolocationErrorMessage(err) {
  switch (err.code) {
    case err.PERMISSION_DENIED:
      return 'Location permission denied. Allow location access and try again.';
    case err.POSITION_UNAVAILABLE:
      return 'Location unavailable — no GPS/network fix.';
    case err.TIMEOUT:
      return 'Timed out getting your location. Try again outdoors with GPS enabled.';
    default:
      return 'Could not get your location.';
  }
}

/**
 * Watch until we have a good fix or time out. Keeps the most accurate reading
 * seen and resolves early when target accuracy is reached.
 * @param {{ timeoutMs?: number, targetAccuracyM?: number, maxRejectM?: number, onRefined?: (p:object)=>void }} [opts]
 */
function watchForBestPosition(opts = {}) {
  const profile = geoProfile();
  const timeoutMs = opts.timeoutMs ?? profile.timeoutMs;
  const targetAccuracyM = opts.targetAccuracyM ?? profile.targetAccuracyM;
  const maxRejectM = opts.maxRejectM ?? profile.maxRejectM;

  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('Geolocation is not supported by this browser.'));
      return;
    }

    const envWarn = locationEnvironmentWarning();
    if (envWarn) console.warn('[Geolocation]', envWarn);

    let best = null;
    let watchId = null;
    let settled = false;
    let lastImproveTs = Date.now();

    const keepWatching = typeof opts.onRefined === 'function';
    let resolvedAccuracy = Infinity;

    const cleanupWatch = () => {
      if (watchId != null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
    };

    const cleanup = () => {
      cleanupWatch();
      clearTimeout(timer);
      clearTimeout(refineTimer);
    };

    let refineTimer = null;

    const pointFrom = (c) => ({
      lon: c.longitude,
      lat: c.latitude,
      accuracy: c.accuracy ?? Infinity,
    });

    const tryResolve = (force = false) => {
      if (!best || settled) return;
      const acc = best.accuracy ?? Infinity;

      if (!force && acc <= targetAccuracyM) {
        settled = true;
        resolvedAccuracy = acc;
        clearTimeout(timer);
        if (!keepWatching) cleanupWatch();
        else {
          refineTimer = setTimeout(cleanupWatch, 30000);
        }
        resolve({ ...best });
        return;
      }

      if (force) {
        settled = true;
        resolvedAccuracy = acc;
        clearTimeout(timer);
        if (acc > maxRejectM) {
          cleanup();
          const hint = isMobileDevice()
            ? 'Enable Precise location, open the app over HTTPS, and try outdoors.'
            : 'Use a phone with GPS over HTTPS, or enable Windows Location Services.';
          reject(
            new Error(
              `Location fix too coarse (±${Math.round(acc)} m). ${hint}`
            )
          );
        } else {
          if (!keepWatching) cleanupWatch();
          else refineTimer = setTimeout(cleanupWatch, 30000);
          resolve({ ...best });
        }
      }
    };

    const onPosition = (pos) => {
      const c = pos.coords;
      const acc = c.accuracy ?? Infinity;
      const point = pointFrom(c);

      if (!best || acc < best.accuracy) {
        best = point;
        lastImproveTs = Date.now();
      }

      if (settled) {
        if (keepWatching && acc < resolvedAccuracy) {
          resolvedAccuracy = acc;
          opts.onRefined?.({ ...point });
        }
        return;
      }

      tryResolve(false);

      // On mobile, if accuracy is still poor but hasn't improved for 8s, accept
      // what we have rather than waiting the full timeout (GPS may be stuck indoors).
      if (
        !settled &&
        isMobileDevice() &&
        acc <= maxRejectM &&
        acc > targetAccuracyM &&
        Date.now() - lastImproveTs > 8000
      ) {
        tryResolve(true);
      }
    };

    const timer = setTimeout(() => {
      if (best) tryResolve(true);
      else if (!settled) {
        settled = true;
        cleanup();
        reject(
          new Error(
            isMobileDevice()
              ? 'Timed out getting your location. Step outdoors, enable GPS/Precise location, and try again.'
              : 'Timed out getting your location. On a phone, enable GPS and try again outdoors.'
          )
        );
      }
    }, timeoutMs);

    watchId = navigator.geolocation.watchPosition(
      onPosition,
      (err) => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error(geolocationErrorMessage(err)));
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: Math.min(timeoutMs, 60000),
      }
    );
  });
}

/**
 * Best-effort current position → { lon, lat, accuracy }.
 * @param {{ timeoutMs?: number, targetAccuracyM?: number, onRefined?: (p:object)=>void }} [opts]
 */
export function getCurrentPosition(opts = {}) {
  log.info('requesting position', { secureContext: window.isSecureContext, mobile: isMobileDevice() });
  const t0 = performance.now();
  return watchForBestPosition(opts).then(
    (p) => {
      log.info(
        `fix ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} ±${Math.round(p.accuracy ?? 0)} m in ${Math.round(performance.now() - t0)} ms`
      );
      return p;
    },
    (err) => {
      log.warn('position failed:', err.message);
      throw err;
    }
  );
}

/** Compute a point `meters` ahead of (lon,lat) along a compass bearing (deg). */
function pointAhead(lon, lat, bearingDeg, meters) {
  const R = 6378137; // Earth radius (m)
  const d = meters / R;
  const brng = Cesium.Math.toRadians(bearingDeg);
  const lat1 = Cesium.Math.toRadians(lat);
  const lon1 = Cesium.Math.toRadians(lon);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng)
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
    );
  return [Cesium.Math.toDegrees(lon2), Cesium.Math.toDegrees(lat2)];
}

/**
 * @param {Cesium.Viewer} viewer
 * @param {{ onUpdate?: (state: object) => void, pitchDeg?: number, range?: number }} [opts]
 */
export function createLiveNavigation(viewer, opts = {}) {
  const pitch = Cesium.Math.toRadians(opts.pitchDeg ?? -89);
  const range = opts.range ?? 600;

  let watchId = null;
  let orientationHandler = null;
  let orientationEvent = null;
  let following = false;
  let last = null; // { lon, lat, rawLon, rawLat, accuracy, speed, gpsHeading, onRoute, routeBearing }
  let headingDeg = null; // compass heading, degrees clockwise from north
  let puck = null;
  let beam = null;
  let accuracy = null;
  let gPuck = null;
  let gAccuracy = null;
  let routeCoords = null; // active OSRM route geometry [[lon,lat], …]
  let routeCum = null; // cumulative distance (m) at each route vertex
  let routeTotal = 0; // total route length (m)
  let offRouteStreak = 0; // consecutive off-route fixes (for re-routing)

  const SNAP_MAX_M = 40; // use snapped point for route progress only within this distance
  const REROUTE_M = 60;
  const REROUTE_ACC_MAX_M = 50; // never auto-reroute on coarse Wi-Fi/IP fixes
  const REROUTE_MIN_MOVE_M = 20; // must actually be moving, not sitting idle
  const REROUTE_STREAK = 3;
  const REROUTE_COOLDOWN_MS = 15000;
  const MAX_JUMP_M = 80; // reject single-fix teleports (bad GPS outliers)
  const SMOOTH_ALPHA = 0.35; // light EMA on raw coords to reduce jitter (not snap)

  let smoothLon = null;
  let smoothLat = null;
  let lastFixTs = 0;
  let lastAcc = Infinity;
  let outlierStreak = 0;
  let lastRerouteTs = 0;
  let rerouteAnchor = null; // [lon, lat] of last fix to detect real movement

  function smoothRaw(lon, lat) {
    if (smoothLon == null) {
      smoothLon = lon;
      smoothLat = lat;
      return { lon, lat };
    }
    smoothLon = smoothLon + SMOOTH_ALPHA * (lon - smoothLon);
    smoothLat = smoothLat + SMOOTH_ALPHA * (lat - smoothLat);
    return { lon: smoothLon, lat: smoothLat };
  }

  /** Drop isolated GPS spikes, but never block much-more-accurate fixes or deadlock. */
  function isOutlierFix(lon, lat, acc, ts) {
    if (smoothLon == null || !lastFixTs) return false;
    // Always accept a fix that is substantially more accurate than our current lock
    // (e.g. coarse Wi-Fi/IP initial fix ±500m followed by real GPS ±25m).
    if (Number.isFinite(lastAcc) && acc < lastAcc * 0.5) return false;
    const dt = (ts - lastFixTs) / 1000;
    if (dt <= 0) return false;
    const jump = haversine([smoothLon, smoothLat], [lon, lat]);
    const accBudget = (acc + (Number.isFinite(lastAcc) ? lastAcc : acc)) * 1.2;
    const maxAllowed = Math.max(MAX_JUMP_M, accBudget, dt * 45);
    return jump > maxAllowed;
  }

  function resetGpsSmoothing() {
    smoothLon = null;
    smoothLat = null;
    lastFixTs = 0;
    lastAcc = Infinity;
    outlierStreak = 0;
    rerouteAnchor = null;
  }
  /** Provide the current route — snap is used for progress/ETA only, not puck position. */
  function setRoute(coords) {
    routeCoords = coords && coords.length > 1 ? coords : null;
    offRouteStreak = 0;
    if (routeCoords) {
      const { cum, total } = cumulativeDistances(routeCoords);
      routeCum = cum;
      routeTotal = total;
    } else {
      routeCum = null;
      routeTotal = 0;
    }
  }

  /** Initial compass bearing (deg, cw from north) from point a→b. */
  function bearingDeg(a, b) {
    const lat1 = Cesium.Math.toRadians(a[1]);
    const lat2 = Cesium.Math.toRadians(b[1]);
    const dLon = Cesium.Math.toRadians(b[0] - a[0]);
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x =
      Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return (Cesium.Math.toDegrees(Math.atan2(y, x)) + 360) % 360;
  }

  /**
   * Project (lon,lat) onto the nearest segment of the route polyline.
   * Returns { lon, lat, dist (m), bearing } or null when no route is set.
   */
  function snapToRoute(lon, lat) {
    if (!routeCoords) return null;
    const mPerDegLat = 111320;
    const mPerDegLon = 111320 * Math.cos(Cesium.Math.toRadians(lat));
    const toXY = (ln, lt) => [ln * mPerDegLon, lt * mPerDegLat];
    const p = toXY(lon, lat);

    let best = null;
    for (let i = 0; i < routeCoords.length - 1; i++) {
      const a = routeCoords[i];
      const b = routeCoords[i + 1];
      const ax = toXY(a[0], a[1]);
      const bx = toXY(b[0], b[1]);
      const dx = bx[0] - ax[0];
      const dy = bx[1] - ax[1];
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? ((p[0] - ax[0]) * dx + (p[1] - ax[1]) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const sx = ax[0] + t * dx;
      const sy = ax[1] + t * dy;
      const dist = Math.hypot(p[0] - sx, p[1] - sy);
      if (!best || dist < best.dist) {
        best = {
          lon: a[0] + t * (b[0] - a[0]),
          lat: a[1] + t * (b[1] - a[1]),
          dist,
          bearing: bearingDeg(a, b),
          segIndex: i,
          t,
        };
      }
    }
    return best;
  }

  /** Distance travelled along the route to a snapped point, in metres. */
  function distanceAlong(snapped) {
    if (!routeCum || !snapped) return null;
    const i = snapped.segIndex;
    const segLen = routeCum[i + 1] - routeCum[i];
    return routeCum[i] + snapped.t * segLen;
  }

  function color(css, a = 1) {
    return Cesium.Color.fromCssColorString(css).withAlpha(a);
  }

  /** Ground-clamped entity position (height 0 + CLAMP_TO_GROUND is required in current Cesium). */
  function groundPosition(lon, lat) {
    return Cesium.Cartesian3.fromDegrees(lon, lat, 0);
  }

  function syncGooglePuck() {
    const gMap = getGoogleMap();
    if (!gMap || !last) return;
    const pos = { lat: last.lon != null ? last.lat : 0, lng: last.lon };
    const useArrow = hasHeading();
    const icon = useArrow
      ? {
          path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
          scale: 6,
          rotation: effectiveHeading(),
          fillColor: '#2563eb',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2,
        }
      : {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: '#2563eb',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 3,
        };

    if (!gPuck) {
      gPuck = new google.maps.Marker({
        map: gMap,
        position: pos,
        zIndex: 950,
        icon,
      });
    } else {
      gPuck.setMap(gMap);
      gPuck.setPosition(pos);
      gPuck.setIcon(icon);
    }

    const rawCenter = { lat: last.rawLat, lng: last.rawLon };
    if (!gAccuracy) {
      gAccuracy = new google.maps.Circle({
        map: gMap,
        center: rawCenter,
        radius: Math.max(last.accuracy ?? 1, 1),
        fillColor: '#2563eb',
        fillOpacity: 0.12,
        strokeColor: '#2563eb',
        strokeOpacity: 0.4,
        strokeWeight: 1,
      });
    } else {
      gAccuracy.setMap(gMap);
      gAccuracy.setCenter(rawCenter);
      gAccuracy.setRadius(Math.max(last.accuracy ?? 1, 1));
    }
  }

  function clearGooglePuck() {
    if (gPuck) {
      gPuck.setMap(null);
      gPuck = null;
    }
    if (gAccuracy) {
      gAccuracy.setMap(null);
      gAccuracy = null;
    }
  }

  function ensureEntities() {
    if (getActiveBasemapMode() === 'google-js') {
      syncGooglePuck();
      return;
    }
    clearGooglePuck();
    if (puck) return;
    // Puck + camera always follow actual GPS (lightly smoothed), never road snap.
    const position = new Cesium.CallbackProperty(
      () => (last ? groundPosition(last.lon, last.lat) : undefined),
      false
    );
    const rawPosition = new Cesium.CallbackProperty(
      () => (last ? groundPosition(last.rawLon, last.rawLat) : undefined),
      false
    );

    accuracy = viewer.entities.add({
      position: rawPosition,
      ellipse: {
        semiMajorAxis: new Cesium.CallbackProperty(
          () => Math.max(last?.accuracy ?? 1, 1),
          false
        ),
        semiMinorAxis: new Cesium.CallbackProperty(
          () => Math.max(last?.accuracy ?? 1, 1),
          false
        ),
        height: 0,
        material: color('#2563eb', 0.12),
        outline: true,
        outlineColor: color('#2563eb', 0.4),
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      },
    });

    // Facing beam: a line from the puck pointing in the current heading
    // (compass if available, otherwise along the road / GPS course).
    beam = viewer.entities.add({
      polyline: {
        positions: new Cesium.CallbackProperty(() => {
          if (!last || !hasHeading()) return undefined;
          const [aLon, aLat] = pointAhead(last.lon, last.lat, effectiveHeading(), 40);
          return Cesium.Cartesian3.fromDegreesArray([last.lon, last.lat, aLon, aLat]);
        }, false),
        width: 6,
        material: new Cesium.PolylineArrowMaterialProperty(color('#22d3ee')),
        clampToGround: true,
      },
    });

    puck = viewer.entities.add({
      position,
      point: {
        pixelSize: 16,
        color: color('#2563eb'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 3,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
  }

  function hasHeading() {
    return (
      headingDeg != null ||
      (last?.onRoute && last.routeBearing != null) ||
      last?.gpsHeading != null
    );
  }

  function effectiveHeading() {
    if (headingDeg != null) return headingDeg; // device compass (best)
    if (last?.onRoute && last.routeBearing != null) return last.routeBearing; // along road
    if (last?.gpsHeading != null) return last.gpsHeading; // GPS course
    return 0;
  }

  function updateCamera() {
    if (!following || !last) return;
    if (getActiveBasemapMode() === 'google-js') {
      const gMap = getGoogleMap();
      gMap?.panTo({ lat: last.lat, lng: last.lon });
      return;
    }
    const center = groundPosition(last.lon, last.lat);
    viewer.camera.lookAt(
      center,
      new Cesium.HeadingPitchRange(
        Cesium.Math.toRadians(effectiveHeading()),
        pitch,
        range
      )
    );
    // CRITICAL: lookAt LOCKS the camera reference frame, which kills manual
    // pan/rotate/zoom. Immediately convert to world coordinates and release the
    // lock so the user can still interact between updates.
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  }

  function emit(source) {
    opts.onUpdate?.({
      lon: last?.lon,
      lat: last?.lat,
      rawLon: last?.rawLon,
      rawLat: last?.rawLat,
      accuracy: last?.accuracy,
      speed: last?.speed,
      heading:
        headingDeg ??
        (last?.onRoute ? last.routeBearing : null) ??
        last?.gpsHeading ??
        null,
      onRoute: last?.onRoute ?? false,
      snapDist: last?.snapDist ?? null,
      distanceAlong: last?.distanceAlong ?? null,
      remaining: last?.remaining ?? null,
      totalRoute: last?.totalRoute ?? null,
      source,
    });
    // We run under requestRenderMode, so explicitly render this frame to reflect
    // the moved puck / beam / accuracy circle (only when a fix actually arrives).
    viewer.scene.requestRender();
  }

  async function startOrientation() {
    if (typeof DeviceOrientationEvent === 'undefined') return false;
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        const resp = await DeviceOrientationEvent.requestPermission();
        if (resp !== 'granted') return false;
      }
    } catch {
      return false;
    }

    orientationHandler = (e) => {
      let hd = null;
      if (
        typeof e.webkitCompassHeading === 'number' &&
        !Number.isNaN(e.webkitCompassHeading)
      ) {
        hd = e.webkitCompassHeading; // iOS: already clockwise from true north
      } else if (e.absolute === true && e.alpha != null) {
        hd = (360 - e.alpha) % 360; // Android absolute orientation
      }
      if (hd == null) return;
      headingDeg = hd;
      emit('compass');
      updateCamera();
    };

    orientationEvent =
      'ondeviceorientationabsolute' in window
        ? 'deviceorientationabsolute'
        : 'deviceorientation';
    window.addEventListener(orientationEvent, orientationHandler, true);
    return true;
  }

  function applyGpsFix(pos) {
    const c = pos.coords;
    const acc = c.accuracy ?? Infinity;
    const ts = pos.timestamp ?? Date.now();

    if (isOutlierFix(c.longitude, c.latitude, acc, ts)) {
      outlierStreak += 1;
      if (outlierStreak < 3) {
        log.warn('Rejected outlier fix', {
          lon: c.longitude,
          lat: c.latitude,
          accuracy: acc,
          streak: outlierStreak,
        });
        return;
      }
      // 3 consecutive fixes agree on the new location — previous lock was stale.
      log.info('Resetting GPS smoothing after 3 consistent fixes at new location');
      resetGpsSmoothing();
    }

    outlierStreak = 0;
    const rawLon = c.longitude;
    const rawLat = c.latitude;
    const { lon, lat } = smoothRaw(rawLon, rawLat);
    lastFixTs = ts;
    lastAcc = acc;

    const snapped = snapToRoute(rawLon, rawLat);
    const onRoute = !!(snapped && snapped.dist <= SNAP_MAX_M && acc <= SNAP_MAX_M);
    // Show route progress even on coarse GPS or while approaching the start of the route.
    const along = snapped
      ? onRoute
        ? distanceAlong(snapped)
        : 0
      : null;

    last = {
      lon,
      lat,
      rawLon,
      rawLat,
      accuracy: acc,
      speed: c.speed,
      gpsHeading:
        c.heading != null && !Number.isNaN(c.heading) ? c.heading : null,
      onRoute,
      snapDist: snapped?.dist ?? null,
      routeBearing: snapped ? snapped.bearing : null,
      distanceAlong: along,
      remaining: along != null ? Math.max(routeTotal - along, 0) : null,
      totalRoute: routeTotal || null,
    };
    ensureEntities();
    emit('gps');
    updateCamera();

    if (routeCoords && snapped) {
      const movedM = rerouteAnchor
        ? haversine(rerouteAnchor, [rawLon, rawLat])
        : 0;
      const isMoving =
        (c.speed != null && !Number.isNaN(c.speed) && c.speed >= 1.5) ||
        movedM >= REROUTE_MIN_MOVE_M;

      if (
        snapped.dist > REROUTE_M &&
        acc <= REROUTE_ACC_MAX_M &&
        isMoving
      ) {
        offRouteStreak += 1;
        if (
          offRouteStreak >= REROUTE_STREAK &&
          Date.now() - lastRerouteTs >= REROUTE_COOLDOWN_MS
        ) {
          offRouteStreak = 0;
          lastRerouteTs = Date.now();
          rerouteAnchor = [rawLon, rawLat];
          log.info('Off-route confirmed while moving — requesting reroute', {
            distM: Math.round(snapped.dist),
            accM: Math.round(acc),
          });
          opts.onOffRoute?.({ lon: rawLon, lat: rawLat });
        }
      } else {
        offRouteStreak = 0;
        if (!rerouteAnchor || movedM >= REROUTE_MIN_MOVE_M) {
          rerouteAnchor = [rawLon, rawLat];
        }
      }
    }
  }

  async function startGeo() {
    resetGpsSmoothing();
    const first = await watchForBestPosition();
    applyGpsFix({
      coords: {
        longitude: first.lon,
        latitude: first.lat,
        accuracy: first.accuracy,
        speed: null,
        heading: null,
      },
      timestamp: Date.now(),
    });

    watchId = navigator.geolocation.watchPosition(
      (pos) => applyGpsFix(pos),
      (err) => console.warn('[Live nav GPS]', geolocationErrorMessage(err)),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 }
    );

    return last;
  }

  async function start() {
    ensureEntities();
    const first = await startGeo(); // throws on denial/timeout/unsupported
    await startOrientation(); // best-effort (no compass on most desktops)

    if (getActiveBasemapMode() === 'google-js') {
      const gMap = getGoogleMap();
      if (gMap) {
        gMap.panTo({ lat: first.lat, lng: first.lon });
        if ((gMap.getZoom() ?? 0) < 16) gMap.setZoom(17);
      }
      following = true;
      return first;
    }

    // Smoothly fly in, then engage the follow-camera.
    // opts.holdRender is main.js's holdContinuousRender — we call it so the
    // ref-counted render hold in main.js stays in sync and doesn't fight us.
    // Falls back to toggling requestRenderMode directly if not provided.
    const holdRender = opts.holdRender ?? ((on) => {
      viewer.scene.requestRenderMode = !on;
    });

    following = false;
    holdRender(true); // keep frames flowing for the full 1.5 s flight
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(first.lon, first.lat, 1200),
      duration: 1.5,
      complete: () => {
        holdRender(false); // back to on-demand
        following = true;
        updateCamera();
      },
      cancel: () => {
        holdRender(false); // restore even on cancel/interrupt
      },
    });
    return first;
  }

  function stop() {
    following = false;
    resetGpsSmoothing();
    if (watchId != null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    if (orientationHandler && orientationEvent) {
      window.removeEventListener(orientationEvent, orientationHandler, true);
      orientationHandler = null;
    }
    clearGooglePuck();
    // Release the locked transform so normal mouse/touch controls return.
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    viewer.scene.requestRender();
  }

  return {
    start,
    stop,
    setRoute,
    getLast: () => last,
    isActive: () => watchId != null,
  };
}