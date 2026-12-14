import * as Cesium from 'cesium';
import { searchNearbyPlaces } from '../geocode/places.js';
import { HAS_GOOGLE_MAPS } from '../config.js';
import { getActiveBasemapMode } from '../basemap/manager.js';
import { getGoogleMap } from '../basemap/googleJs.js';

const POI_COLORS = {
  hospital: '#ef4444',
  pharmacy: '#22c55e',
  police: '#3b82f6',
  restaurant: '#f59e0b',
  bank: '#a855f7',
  gas_station: '#14b8a6',
  default: '#f97316',
};

/**
 * Cesium billboard layer for Google Places Nearby results.
 * Shows clickable POI icons on top of the Google+Cesium stack.
 */
export function createGooglePoiLayer(viewer, { onSelect } = {}) {
  /** @type {Cesium.Entity[]} */
  let entities = [];
  /** @type {google.maps.Marker[]} */
  let gMarkers = [];
  let gIdleListener = null;
  let enabled = true;
  let busy = false;
  let lastFetchKey = '';
  let timer = null;
  let category = 'hospital';

  function clear() {
    entities.forEach((e) => viewer.entities.remove(e));
    entities = [];
    gMarkers.forEach((m) => m.setMap(null));
    gMarkers = [];
    if (!viewer.isDestroyed()) viewer.scene.requestRender();
  }

  function colorFor(types, fallback) {
    for (const t of types ?? []) {
      if (POI_COLORS[t]) return POI_COLORS[t];
    }
    return POI_COLORS[fallback] ?? POI_COLORS.default;
  }

  function draw(places) {
    clear();
    if (getActiveBasemapMode() === 'google-js' && getGoogleMap()) {
      const gMap = getGoogleMap();
      for (const p of places) {
        const marker = new google.maps.Marker({
          map: gMap,
          position: { lat: p.lat, lng: p.lon },
          title: p.displayName,
          zIndex: 400,
          icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 7,
            fillColor: colorFor(p.types, category),
            fillOpacity: 1,
            strokeColor: '#ffffff',
            strokeWeight: 2,
          },
        });
        marker.addListener('click', () => {
          if (onSelect) onSelect(p);
        });
        gMarkers.push(marker);
      }
      return;
    }

    for (const p of places) {
      const color = Cesium.Color.fromCssColorString(colorFor(p.types, category));
      const entity = viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(p.lon, p.lat, 0),
        point: {
          pixelSize: 12,
          color,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: p.displayName,
          font: 'bold 11px Inter, system-ui, sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          pixelOffset: new Cesium.Cartesian2(0, -14),
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#0a0e14').withAlpha(0.72),
          backgroundPadding: new Cesium.Cartesian2(6, 4),
          scaleByDistance: new Cesium.NearFarScalar(200, 1.0, 8000, 0.0),
        },
        properties: {
          place: p,
        },
      });
      entities.push(entity);
    }
    viewer.scene.requestRender();
  }

  async function refresh() {
    if (!enabled || !HAS_GOOGLE_MAPS || busy) return;
    const mode = getActiveBasemapMode();
    if (mode !== 'google-js' && mode !== 'cesium') return;

    let lat;
    let lon;
    let radiusM;

    if (mode === 'google-js') {
      const gMap = getGoogleMap();
      if (!gMap) return;
      ensureGoogleIdleListener(gMap);
      const zoom = gMap.getZoom() ?? 0;
      if (zoom < 12) {
        clear();
        lastFetchKey = '';
        return;
      }
      const c = gMap.getCenter();
      if (!c) return;
      lat = c.lat();
      lon = c.lng();
      radiusM = zoom >= 16 ? 2500 : zoom >= 14 ? 5000 : 8000;
    } else {
      const carto = viewer.camera.positionCartographic;
      if (!carto) return;
      const height = carto.height;
      // Only show nearby POIs when zoomed in enough
      if (height > 12_000) {
        clear();
        lastFetchKey = '';
        return;
      }
      lat = Cesium.Math.toDegrees(carto.latitude);
      lon = Cesium.Math.toDegrees(carto.longitude);
      radiusM = height < 1500 ? 2500 : height < 4000 ? 5000 : 8000;
    }

    const key = `${mode}:${category}:${lat.toFixed(3)},${lon.toFixed(3)}`;
    if (key === lastFetchKey) return;
    lastFetchKey = key;

    busy = true;
    try {
      const places = await searchNearbyPlaces(
        { lon, lat },
        { type: category, radiusM, limit: 14 }
      );
      if (places.length) draw(places);
    } catch (err) {
      console.warn('[Korridor] Google POI layer:', err);
    } finally {
      busy = false;
    }
  }

  function ensureGoogleIdleListener(gMap) {
    if (gIdleListener) return;
    gIdleListener = gMap.addListener('idle', scheduleRefresh);
  }

  function scheduleRefresh() {
    clearTimeout(timer);
    timer = setTimeout(() => refresh(), 700);
  }

  const removeCam = viewer.camera.changed.addEventListener(scheduleRefresh);
  const onModeChange = () => {
    clear();
    lastFetchKey = '';
    scheduleRefresh();
  };
  window.addEventListener('korridor:basemap-mode', onModeChange);

  const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  handler.setInputAction((click) => {
    const picked = viewer.scene.pick(click.position);
    const entity = picked?.id;
    if (!entity || !entities.includes(entity)) return;
    const place = entity.properties?.place?.getValue?.(Cesium.JulianDate.now());
    if (place && onSelect) onSelect(place);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  // Initial fetch after short delay (map may still be loading)
  scheduleRefresh();

  return {
    setCategory(next) {
      category = next;
      lastFetchKey = '';
      scheduleRefresh();
    },
    setEnabled(on) {
      enabled = on;
      if (!on) clear();
      else scheduleRefresh();
    },
    refresh,
    destroy() {
      clearTimeout(timer);
      removeCam();
      window.removeEventListener('korridor:basemap-mode', onModeChange);
      if (gIdleListener) {
        google.maps.event.removeListener(gIdleListener);
        gIdleListener = null;
      }
      handler.destroy();
      clear();
    },
  };
}
