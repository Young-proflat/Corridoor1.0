import * as Cesium from 'cesium';
import { flattenSteps } from '../routing.js';
import { fmtDuration, fmtDistance } from '../ui/formatters.js';
import { $ } from '../ui/dom.js';
import { getActiveBasemapMode } from '../basemap/manager.js';
import { getGoogleMap } from '../basemap/googleJs.js';

/**
 * Map pins, route polylines, turn-by-turn UI, and routing state.
 * Renders natively in either Cesium 3D or standalone 2D Google Maps depending on active basemap mode.
 * @param {Cesium.Viewer} viewer
 * @param {{ liveRef: { current: object|null }, useGooglePhotorealistic: boolean }} opts
 */
export function createRouteDisplay(viewer, { liveRef, useGooglePhotorealistic }) {
  let mapEntities = [];
  let routeLineEntities = [];
  let myLocationPin = null;

  /** Google 2D overlays */
  let gPolylines = [];
  let gMarkers = [];
  let gLocationMarker = null;
  let gLocationCircle = null;

  let activeRoutes = [];
  let selectedIdx = 0;
  let navOrigin = null;
  let navDest = null;
  let navSteps = [];
  let pinnedRecords = []; // { lon, lat, cssColor, label }

  const ROUTE_CLASSIFICATION = useGooglePhotorealistic
    ? Cesium.ClassificationType.CESIUM_3D_TILE
    : Cesium.ClassificationType.TERRAIN;

  const is2d = () => getActiveBasemapMode() === 'google-js' && !!getGoogleMap();

  function clearGoogleLines() {
    gPolylines.forEach((p) => p.setMap(null));
    gPolylines = [];
  }

  function clearGoogleAll() {
    clearGoogleLines();
    gMarkers.forEach((m) => m.setMap(null));
    gMarkers = [];
    if (gLocationMarker) {
      gLocationMarker.setMap(null);
      gLocationMarker = null;
    }
    if (gLocationCircle) {
      gLocationCircle.setMap(null);
      gLocationCircle = null;
    }
  }

  function clearRouteLines() {
    routeLineEntities.forEach((e) => viewer.entities.remove(e));
    routeLineEntities = [];
    clearGoogleLines();
  }

  function hideNavUI() {
    $('altRoutes').hidden = true;
    $('navProgress').hidden = true;
    $('turnsWrap').hidden = true;
  }

  function clearCesiumAll() {
    mapEntities.forEach((e) => viewer.entities.remove(e));
    mapEntities = [];
    if (myLocationPin) {
      viewer.entities.remove(myLocationPin);
      myLocationPin = null;
    }
    routeLineEntities.forEach((e) => viewer.entities.remove(e));
    routeLineEntities = [];
  }

  function clearMap() {
    clearCesiumAll();
    clearGoogleAll();
    pinnedRecords = [];
    hideNavUI();
    liveRef.current?.setRoute(null);
    viewer.scene.requestRender();
  }

  function showMyLocationPreview(lon, lat, accuracyM, holdContinuousRender) {
    const acc = accuracyM ?? 50;
    const accLabel = accuracyM != null ? ` (±${Math.round(accuracyM)} m)` : '';

    if (is2d()) {
      const gMap = getGoogleMap();
      if (gLocationMarker) gLocationMarker.setMap(null);
      if (gLocationCircle) gLocationCircle.setMap(null);
      gLocationMarker = new google.maps.Marker({
        map: gMap,
        position: { lat, lng: lon },
        title: `You are here${accLabel}`,
        zIndex: 900,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: '#2563eb',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 3,
        },
      });
      gLocationCircle = new google.maps.Circle({
        map: gMap,
        center: { lat, lng: lon },
        radius: Math.max(acc, 1),
        fillColor: '#2563eb',
        fillOpacity: 0.14,
        strokeColor: '#2563eb',
        strokeOpacity: 0.45,
        strokeWeight: 1,
      });
      gMap.panTo({ lat, lng: lon });
      if ((gMap.getZoom() ?? 0) < 15) gMap.setZoom(16);
      return;
    }

    if (myLocationPin) viewer.entities.remove(myLocationPin);
    myLocationPin = viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(lon, lat, 0),
      point: {
        pixelSize: 14,
        color: Cesium.Color.fromCssColorString('#2563eb'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 3,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      label: {
        text: `You are here${accLabel}`,
        font: 'bold 11px Inter, system-ui, sans-serif',
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        pixelOffset: new Cesium.Cartesian2(0, -18),
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    holdContinuousRender(true);
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat, Math.max(acc * 4, 800)),
      duration: 1.2,
      complete: () => holdContinuousRender(false),
      cancel: () => holdContinuousRender(false),
    });
    viewer.scene.requestRender();
  }

  function drawPinOnly(lon, lat, cssColor, label) {
    if (is2d()) {
      const gMap = getGoogleMap();
      const marker = new google.maps.Marker({
        map: gMap,
        position: { lat, lng: lon },
        title: label,
        zIndex: 500,
        label: {
          text: label,
          color: '#ffffff',
          fontWeight: 'bold',
          fontSize: '11px',
        },
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 9,
          fillColor: cssColor,
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2.5,
          labelOrigin: new google.maps.Point(0, -2.5),
        },
      });
      gMarkers.push(marker);
      return;
    }

    const entity = viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(lon, lat, 0),
      point: {
        pixelSize: 13,
        color: Cesium.Color.fromCssColorString(cssColor),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2.5,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      label: {
        text: label,
        font: 'bold 12px Inter, system-ui, sans-serif',
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        pixelOffset: new Cesium.Cartesian2(0, -20),
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    mapEntities.push(entity);
  }

  function addPin(lon, lat, colorOrCss, label) {
    const cssColor =
      typeof colorOrCss === 'string'
        ? colorOrCss
        : colorOrCss?.toCssColorString?.() ?? '#3b82f6';
    pinnedRecords.push({ lon, lat, cssColor, label });
    drawPinOnly(lon, lat, cssColor, label);
  }

  function drawRouteLine(coordinates, { color, zIndex, routeIndex }) {
    if (is2d()) {
      const gMap = getGoogleMap();
      const path = coordinates.map(([lon, lat]) => ({ lat, lng: lon }));
      const casing = new google.maps.Polyline({
        map: gMap,
        path,
        strokeColor: '#ffffff',
        strokeOpacity: 0.9,
        strokeWeight: 10,
        zIndex,
        clickable: routeIndex != null,
      });
      const core = new google.maps.Polyline({
        map: gMap,
        path,
        strokeColor: color,
        strokeOpacity: 0.95,
        strokeWeight: 6,
        zIndex: zIndex + 1,
        clickable: routeIndex != null,
      });
      if (routeIndex != null) {
        casing.addListener('click', () => selectRoute(routeIndex));
        core.addListener('click', () => selectRoute(routeIndex));
      }
      gPolylines.push(casing, core);
      return;
    }

    const positions = coordinates.map(([lon, lat]) =>
      Cesium.Cartesian3.fromDegrees(lon, lat)
    );
    const casing = viewer.entities.add({
      polyline: {
        positions,
        width: 13,
        material: Cesium.Color.WHITE.withAlpha(0.9),
        clampToGround: true,
        classificationType: ROUTE_CLASSIFICATION,
        zIndex,
      },
    });
    const core = viewer.entities.add({
      polyline: {
        positions,
        width: 7,
        material: new Cesium.PolylineGlowMaterialProperty({
          glowPower: 0.3,
          taperPower: 1,
          color: Cesium.Color.fromCssColorString(color),
        }),
        clampToGround: true,
        classificationType: ROUTE_CLASSIFICATION,
        zIndex: zIndex + 1,
      },
    });
    routeLineEntities.push(casing, core);
  }

  function drawAlternatives() {
    clearRouteLines();
    activeRoutes.forEach((r, i) => {
      if (i === selectedIdx) return;
      drawRouteLine(r.geometry.coordinates, { color: '#94a3b8', zIndex: 1, routeIndex: i });
    });
    const sel = activeRoutes[selectedIdx];
    if (sel) drawRouteLine(sel.geometry.coordinates, { color: '#ef4444', zIndex: 10, routeIndex: selectedIdx });
  }

  function renderAltList() {
    const list = $('altRoutes');
    if (activeRoutes.length <= 1) {
      list.hidden = true;
      list.innerHTML = '';
      return;
    }
    list.innerHTML = '';
    activeRoutes.forEach((r, i) => {
      const li = document.createElement('li');
      li.className = 'alt-route' + (i === selectedIdx ? ' selected' : '');
      const swatch = i === selectedIdx ? '#ef4444' : '#94a3b8';
      const fastest = i === 0 ? '<span class="alt-fastest">Fastest</span>' : '';
      li.innerHTML =
        `<span class="alt-swatch" style="background:${swatch}"></span>` +
        `<span class="alt-meta">` +
        `<span class="alt-title">Route ${i + 1} · ${fmtDuration(r.duration)}</span>` +
        `<span class="alt-sub">${fmtDistance(r.distance)}</span></span>` +
        fastest;
      li.addEventListener('click', () => selectRoute(i));
      list.appendChild(li);
    });
    list.hidden = false;
  }

  function renderTurns(route) {
    const steps = flattenSteps(route);
    let acc = 0;
    navSteps = steps.map((s) => {
      const startDist = acc;
      acc += s.distance ?? 0;
      return { ...s, startDist };
    });

    const ol = $('turnList');
    ol.innerHTML = '';
    steps.forEach((s, i) => {
      const li = document.createElement('li');
      li.innerHTML =
        `<span class="turn-idx">${i + 1}</span>` +
        `<span class="turn-text">${s.text}</span>` +
        `<span class="turn-dist">${s.distance > 0 ? fmtDistance(s.distance) : ''}</span>`;
      ol.appendChild(li);
    });
    $('turnsCount').textContent = `${steps.length} steps`;
    $('turnsWrap').hidden = false;
    ol.hidden = false;
  }

  function updateNextTurn(along) {
    if (along == null || !navSteps.length) return;
    const next = navSteps.find((st) => st.startDist > along + 5);
    const ol = $('turnList');
    [...ol.children].forEach((li, i) =>
      li.classList.toggle('active', navSteps[i] === next)
    );
    if (next) {
      $('navNext').textContent = `In ${fmtDistance(Math.max(next.startDist - along, 0))}: ${next.text}`;
    } else {
      $('navNext').textContent = 'Approaching your destination';
    }
  }

  function selectRoute(i) {
    const r = activeRoutes[i];
    if (!r) return;
    selectedIdx = i;
    drawAlternatives();
    $('routeDuration').textContent = fmtDuration(r.duration);
    $('routeDistance').textContent = fmtDistance(r.distance);
    $('routeInfo').hidden = false;
    renderAltList();
    renderTurns(r);
    liveRef.current?.setRoute(r.geometry.coordinates);
    $('navProgress').hidden = true;
    if (!is2d()) viewer.scene.requestRender();
  }

  function applyRoutes(routes, origin, dest) {
    clearMap();
    activeRoutes = routes;
    navOrigin = origin;
    navDest = dest;
    selectedIdx = 0;
    addPin(origin.lon, origin.lat, '#22c55e', 'Origin');
    addPin(dest.lon, dest.lat, '#ef4444', 'Destination');
    selectRoute(0);
  }

  /** Frame all active routes & pins in whichever map engine is active. */
  async function fitView(holdContinuousRender) {
    if (is2d()) {
      const gMap = getGoogleMap();
      const bounds = new google.maps.LatLngBounds();
      let count = 0;
      for (const p of pinnedRecords) {
        bounds.extend({ lat: p.lat, lng: p.lon });
        count++;
      }
      for (const r of activeRoutes) {
        for (const [lon, lat] of r.geometry.coordinates) {
          bounds.extend({ lat, lng: lon });
          count++;
        }
      }
      if (count > 0) {
        gMap.fitBounds(bounds, { top: 48, right: 48, bottom: 48, left: 48 });
      }
      return;
    }

    holdContinuousRender?.(true);
    await viewer.flyTo(viewer.entities, {
      duration: 2.5,
      offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-89), 0),
    });
    holdContinuousRender?.(false);
  }

  // Re-render current routes & pins onto the new engine when basemap mode switches.
  window.addEventListener('korridor:basemap-mode', () => {
    clearCesiumAll();
    clearGoogleAll();
    for (const p of pinnedRecords) {
      drawPinOnly(p.lon, p.lat, p.cssColor, p.label);
    }
    if (activeRoutes.length) {
      drawAlternatives();
      fitView(null);
    }
  });

  return {
    clearMap,
    addPin,
    applyRoutes,
    fitView,
    showMyLocationPreview,
    updateNextTurn,
    getNavOrigin: () => navOrigin,
    getNavDest: () => navDest,
    getActiveRoutes: () => activeRoutes,
    getSelectedIdx: () => selectedIdx,
  };
}
