import * as Cesium from 'cesium';

// Open-Meteo — free, no API key required, full global (incl. Nigeria) coverage.
const OPEN_METEO = 'https://api.open-meteo.com/v1/forecast';

/**
 * Fetch current weather for a coordinate from Open-Meteo.
 * Note: `visibility` is an hourly-only variable, so we request it under
 * `hourly` and pick the value matching the current hour.
 * @returns {Promise<{temperature:number, precipitation:number,
 *   cloudCover:number, weatherCode:number, visibility:(number|null)}>}
 */
export async function fetchWeather(lat, lon) {
  const url =
    `${OPEN_METEO}?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,precipitation,cloud_cover,weather_code` +
    `&hourly=visibility&forecast_days=1&timezone=auto`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo error (HTTP ${res.status})`);
  const data = await res.json();

  const c = data.current ?? {};
  let visibility = null;
  if (data.hourly?.visibility?.length) {
    const key = (c.time ?? '').slice(0, 13); // YYYY-MM-DDTHH
    const i = data.hourly.time.findIndex((t) => t.slice(0, 13) === key);
    visibility = data.hourly.visibility[i >= 0 ? i : 0];
  }

  return {
    temperature: c.temperature_2m ?? null,
    precipitation: c.precipitation ?? 0,
    cloudCover: c.cloud_cover ?? 0,
    weatherCode: c.weather_code ?? 0,
    visibility,
  };
}

/**
 * Map a WMO weather code (Open-Meteo) to a human-readable condition.
 */
export function weatherCodeLabel(code) {
  const map = {
    0: 'Clear sky',
    1: 'Mainly clear',
    2: 'Partly cloudy',
    3: 'Overcast',
    45: 'Fog',
    48: 'Rime fog',
    51: 'Light drizzle',
    53: 'Drizzle',
    55: 'Heavy drizzle',
    56: 'Freezing drizzle',
    57: 'Freezing drizzle',
    61: 'Light rain',
    63: 'Rain',
    65: 'Heavy rain',
    66: 'Freezing rain',
    67: 'Freezing rain',
    71: 'Light snow',
    73: 'Snow',
    75: 'Heavy snow',
    77: 'Snow grains',
    80: 'Light showers',
    81: 'Showers',
    82: 'Violent showers',
    85: 'Snow showers',
    86: 'Snow showers',
    95: 'Thunderstorm',
    96: 'Thunderstorm w/ hail',
    99: 'Thunderstorm w/ hail',
  };
  return map[code] ?? 'Unknown';
}

/**
 * Generate a soft circular particle sprite as a data URI (avoids shipping an asset).
 */
function makeRainSprite() {
  const canvas = document.createElement('canvas');
  canvas.width = 8;
  canvas.height = 8;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(4, 4, 0, 4, 4, 4);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 8, 8);
  return canvas.toDataURL();
}

/**
 * Map precipitation (mm) to a rain particle emission rate. 0 = no rain.
 */
function precipitationToEmission(mm) {
  if (mm <= 0) return 0;
  if (mm < 0.5) return 3000; // light
  if (mm < 4) return 9000; // moderate
  return 18000; // heavy
}

/**
 * Create a weather-effects controller bound to a Cesium viewer.
 * Renders camera-following rain particles and visibility-driven fog.
 */
export function createWeatherEffects(viewer) {
  const scene = viewer.scene;
  const camera = scene.camera;
  const sprite = makeRainSprite();

  let rainSystem = null;
  let removeFollow = null;
  const gravity = new Cesium.Cartesian3();
  const matrixScratch = new Cesium.Matrix4();

  function rainUpdate(particle, dt) {
    Cesium.Cartesian3.normalize(particle.position, gravity);
    Cesium.Cartesian3.multiplyByScalar(gravity, -1050.0 * dt, gravity);
    particle.velocity = Cesium.Cartesian3.add(particle.velocity, gravity, particle.velocity);
  }

  function clearRain() {
    if (rainSystem) {
      scene.primitives.remove(rainSystem);
      rainSystem = null;
    }
    if (removeFollow) {
      removeFollow();
      removeFollow = null;
    }
  }

  function setRain(emissionRate) {
    clearRain();
    if (emissionRate <= 0) return;

    rainSystem = scene.primitives.add(
      new Cesium.ParticleSystem({
        modelMatrix: Cesium.Matrix4.fromTranslation(camera.positionWC),
        speed: -1.0,
        lifetime: 15.0,
        emitter: new Cesium.CircleEmitter(100000.0),
        startScale: 1.0,
        endScale: 0.0,
        image: sprite,
        emissionRate,
        startColor: new Cesium.Color(0.27, 0.5, 0.7, 0.0),
        endColor: new Cesium.Color(0.27, 0.5, 0.7, 0.95),
        imageSize: new Cesium.Cartesian2(12.0, 24.0),
        updateCallback: rainUpdate,
      })
    );

    // Keep the rain volume centered on the camera each frame.
    removeFollow = scene.preRender.addEventListener(() => {
      if (rainSystem) {
        rainSystem.modelMatrix = Cesium.Matrix4.fromTranslation(camera.positionWC, matrixScratch);
      }
    });
  }

  function setFog(visibilityMeters) {
    scene.fog.enabled = true;
    const v = visibilityMeters ?? 20000;
    if (v >= 10000) {
      scene.fog.density = 0.0001;
    } else {
      const t = Cesium.Math.clamp((10000 - v) / 9500, 0, 1); // 0 @10km → 1 @500m
      scene.fog.density = Cesium.Math.lerp(0.0001, 0.0018, t);
    }
  }

  return {
    /** Apply effects for a weather reading, or clear them if disabled. */
    apply(weather, enabled) {
      if (!enabled || !weather) {
        this.clear();
        return;
      }
      setRain(precipitationToEmission(weather.precipitation));
      setFog(weather.visibility);
    },
    /** Remove all weather effects and reset fog. */
    clear() {
      clearRain();
      scene.fog.density = 0.0001;
    },
  };
}
