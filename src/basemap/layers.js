import * as Cesium from 'cesium';
import { GOOGLE_ION_ASSET_ID, GOOGLE_MAPS_KEY } from '../config.js';

function osmLayer() {
  const provider = new Cesium.OpenStreetMapImageryProvider({
    url: 'https://tile.openstreetmap.org/',
    maximumLevel: 19,
  });
  return new Cesium.ImageryLayer(provider);
}

async function bingLayer(style) {
  const provider = await Cesium.createWorldImageryAsync({ style });
  const layer = new Cesium.ImageryLayer(provider);
  layer.brightness = 1.25;
  layer.gamma = 1.1;
  layer.saturation = 1.15;
  return layer;
}

async function googleMapTilesLayer(mapType) {
  let provider;
  if (GOOGLE_ION_ASSET_ID) {
    provider = await Cesium.Google2DImageryProvider.fromIonAssetId({
      assetId: Number(GOOGLE_ION_ASSET_ID),
      mapType,
    });
  } else if (GOOGLE_MAPS_KEY) {
    Cesium.GoogleMaps.defaultApiKey = GOOGLE_MAPS_KEY;
    provider = await Cesium.Google2DImageryProvider.fromUrl({ mapType });
  } else {
    throw new Error('Google basemap needs VITE_GOOGLE_MAPS_KEY in .env');
  }
  return new Cesium.ImageryLayer(provider);
}

export function isGoogleBasemapId(id) {
  return id.startsWith('google-');
}

export function isGoogleBasemapAvailable() {
  return !!(GOOGLE_ION_ASSET_ID || GOOGLE_MAPS_KEY);
}

/** Extract a readable message from Cesium RequestErrorEvent or Error. */
export function parseBasemapError(err) {
  if (!err) return 'Unknown basemap error';
  if (typeof err.message === 'string' && err.message.trim()) return err.message;

  const raw = err.response ?? err.message ?? '';
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      const msg = parsed?.error?.message;
      if (msg) return msg;
    } catch {
      if (raw.includes('Map Tiles API')) return raw;
    }
  }

  if (err.statusCode === 403) {
    return (
      'Google Map Tiles API is disabled for this key. Enable it at ' +
      'console.cloud.google.com/apis/library/tile.googleapis.com or use the JS underlay fallback.'
    );
  }

  return String(err);
}

/**
 * @param {string} id
 * @returns {Promise<Cesium.ImageryLayer>}
 */
export async function createBasemapLayer(id) {
  switch (id) {
    case 'osm':
      return osmLayer();
    case 'bing-aerial-labels':
      return bingLayer(Cesium.IonWorldImageryStyle.AERIAL_WITH_LABELS);
    case 'bing-aerial':
      return bingLayer(Cesium.IonWorldImageryStyle.AERIAL);
    case 'bing-road':
      return bingLayer(Cesium.IonWorldImageryStyle.ROAD);
    case 'google-satellite':
      return googleMapTilesLayer('satellite');
    case 'google-roadmap':
      return googleMapTilesLayer('roadmap');
    case 'google-hybrid':
      return googleMapTilesLayer('satellite');
    case 'google-terrain':
      return googleMapTilesLayer('roadmap');
    default:
      return osmLayer();
  }
}
