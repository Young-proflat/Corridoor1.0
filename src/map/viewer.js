import * as Cesium from 'cesium';
import { applyBasemap } from '../basemap/manager.js';
import { createWeatherEffects } from '../weather.js';
import {
  CESIUM_TOKEN,
  DEFAULT_BASEMAP,
  THEME,
  USE_GOOGLE_PHOTOREALISTIC,
  STARTUP_CAMERA,
} from '../config.js';

function tuneTilesetForNav(tileset) {
  tileset.cacheBytes = 536_870_912;
  tileset.maximumCacheOverflowBytes = 268_435_456;
  tileset.cullRequestsWhileMoving = true;
  tileset.cullRequestsWhileMovingMultiplier = 120.0;
  tileset.preloadWhenHidden = true;
}

/**
 * Create and configure the Cesium viewer, basemap, buildings, weather, and render loop.
 * @param {{ setStatus: (msg: string, type?: string) => void }} opts
 */
export function initMap({ setStatus }) {
  Cesium.Ion.defaultAccessToken = CESIUM_TOKEN;

  const viewer = new Cesium.Viewer('cesiumContainer', {
    ...(USE_GOOGLE_PHOTOREALISTIC
      ? {}
      : { terrain: Cesium.Terrain.fromWorldTerrain() }),
    contextOptions: {
      webgl: { alpha: true },
    },
    scene3DOnly: true,
    geocoder: false,
    baseLayerPicker: false,
    navigationHelpButton: false,
    sceneModePicker: false,
    homeButton: false,
    animation: false,
    timeline: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
  });

  viewer.imageryLayers.removeAll();
  applyBasemap(viewer, DEFAULT_BASEMAP)
    .then((result) => {
      if (result.features === 'full') {
        setStatus(
          'Google basemap + Cesium 3D active — POI icons, Places geocoding, buildings & routes.',
          'success'
        );
      } else if (result.usedFallback) {
        setStatus(
          'Map Tiles API off — using full Google Maps JS basemap under Cesium 3D.',
          'error'
        );
      }
    })
    .catch((err) => {
      console.error('[Korridor] Basemap load failed:', err);
      applyBasemap(viewer, 'osm').catch((e) => console.error('[Korridor] OSM fallback failed:', e));
    });

  const scene = viewer.scene;
  scene.globe.enableLighting = true;
  scene.fog.enabled = true;
  scene.globe.showGroundAtmosphere = true;
  scene.postProcessStages.fxaa.enabled = true;
  scene.screenSpaceCameraController.enableCollisionDetection = true;
  scene.requestRenderMode = true;
  scene.maximumRenderTimeChange = Infinity;
  scene.globe.tileCacheSize = 1000;
  scene.globe.atmosphereHueShift = THEME.atmosphereHueShift;
  scene.globe.atmosphereBrightnessShift = THEME.atmosphereBrightnessShift;
  scene.globe.atmosphereSaturationShift = THEME.atmosphereSaturationShift;

  const camCtrl = scene.screenSpaceCameraController;
  camCtrl.enableInputs = true;
  camCtrl.enableZoom = true;
  camCtrl.enableRotate = true;
  camCtrl.enableTranslate = true;
  camCtrl.enableTilt = true;
  camCtrl.enableLook = true;
  camCtrl.zoomEventTypes = [Cesium.CameraEventType.WHEEL, Cesium.CameraEventType.PINCH];
  camCtrl.minimumZoomDistance = 30;
  camCtrl.maximumZoomDistance = 20_000_000;
  camCtrl.inertiaZoom = 0.5;

  const headlight = new Cesium.DirectionalLight({
    direction: scene.camera.directionWC.clone(),
  });
  scene.light = headlight;
  scene.preRender.addEventListener(() => {
    Cesium.Cartesian3.clone(scene.camera.directionWC, headlight.direction);
  });

  if (USE_GOOGLE_PHOTOREALISTIC) {
    Cesium.createGooglePhotorealistic3DTileset({ onlyUsingWithGoogleGeocoder: true })
      .then((tileset) => {
        if (viewer.isDestroyed()) return;
        tuneTilesetForNav(tileset);
        viewer.scene.primitives.add(tileset);
        viewer.scene.globe.show = false;
        document.querySelector('.basemap-row')?.setAttribute('hidden', '');
      })
      .catch((err) => {
        console.error('[Korridor] 3D buildings load failed:', err);
        setStatus('Could not load 3D buildings — showing satellite imagery for now.', 'error');
      });
  } else {
    Cesium.createOsmBuildingsAsync()
      .then((tileset) => {
        if (viewer.isDestroyed()) return;
        const a = THEME.buildingAlpha;
        tileset.style = new Cesium.Cesium3DTileStyle({
          defines: { h: "${feature['cesium#estimatedHeight']}" },
          color: {
            conditions: [
              ['${h} >= 100', `color('${THEME.buildingTall}', ${a})`],
              ['${h} >= 50', `color('${THEME.buildingMid}', ${a})`],
              ['${h} >= 20', `color('${THEME.buildingLow}', ${a})`],
              ['true', `color('${THEME.buildingBase}', ${a})`],
            ],
          },
        });
        tuneTilesetForNav(tileset);
        viewer.scene.primitives.add(tileset);
      })
      .catch((err) => console.error('[Korridor] Buildings load failed:', err));
  }

  const weatherFx = createWeatherEffects(viewer);
  let lastWeather = null;
  let renderHolders = 0;
  let rainHeld = false;

  function holdContinuousRender(on) {
    renderHolders = Math.max(0, renderHolders + (on ? 1 : -1));
    scene.requestRenderMode = renderHolders === 0;
    scene.requestRender();
  }

  function applyWeather(weather, enabled) {
    weatherFx.apply(weather, enabled);
    const rainActive = !!(enabled && weather && weather.precipitation > 0);
    if (rainActive && !rainHeld) {
      holdContinuousRender(true);
      rainHeld = true;
    } else if (!rainActive && rainHeld) {
      holdContinuousRender(false);
      rainHeld = false;
    }
  }

  holdContinuousRender(true);
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(
      STARTUP_CAMERA.lon,
      STARTUP_CAMERA.lat,
      STARTUP_CAMERA.height
    ),
    duration: 2,
    complete: () => holdContinuousRender(false),
    cancel: () => holdContinuousRender(false),
  });

  return {
    viewer,
    holdContinuousRender,
    applyWeather,
    getLastWeather: () => lastWeather,
    setLastWeather: (w) => {
      lastWeather = w;
    },
    useGooglePhotorealistic: USE_GOOGLE_PHOTOREALISTIC,
  };
}
