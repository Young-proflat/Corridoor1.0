import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import cesium from 'vite-plugin-cesium';
import {
  handleGoogleGeocode,
  handleNominatimSearch,
  handleVoiceTranscribe,
} from './api/_lib/handlers.js';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

/** Wrap an API handler so every request is logged in the dev terminal. */
function withLog(name, handler, env) {
  return async (req, res) => {
    const t0 = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - t0;
      const tag = res.statusCode >= 400 ? '\x1b[31m' : '\x1b[32m';
      console.log(
        `\x1b[36m[api]\x1b[0m ${req.method} ${name}${req.url && req.url !== '/' ? req.url : ''} → ${tag}${res.statusCode}\x1b[0m ${ms}ms`
      );
    });
    try {
      await handler(req, res, env);
    } catch (err) {
      console.error(`[api] ${name} crashed:`, err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: 'Internal error' }));
      }
    }
  };
}

export default defineConfig(({ mode }) => {
  // Always load .env from the project root (where this file lives), not process.cwd().
  const env = loadEnv(mode, projectRoot, '');

  return {
    plugins: [
      cesium(),
      {
        name: 'korridor-api-dev',
        configureServer(server) {
          const keys = {
            OPENROUTER_API_KEY: !!env.OPENROUTER_API_KEY,
            VITE_CESIUM_TOKEN: !!env.VITE_CESIUM_TOKEN,
            VITE_GOOGLE_MAPS_KEY: !!(env.VITE_GOOGLE_MAPS_KEY || env.GOOGLE_API_KEY),
            VITE_OSRM_URL: env.VITE_OSRM_URL || '(default)',
          };
          console.log('\x1b[36m[api]\x1b[0m env check:', keys);

          server.middlewares.use(
            '/api/voice/transcribe',
            withLog('/api/voice/transcribe', handleVoiceTranscribe, env)
          );
          server.middlewares.use(
            '/api/google/geocode',
            withLog('/api/google/geocode', handleGoogleGeocode, env)
          );
          server.middlewares.use(
            '/nominatim/search',
            withLog('/nominatim/search', handleNominatimSearch, env)
          );
        },
      },
    ],
    build: {
      outDir: 'dist',
      sourcemap: false,
    },
    server: {
      port: 3000,
      host: true,
      open: true,
      proxy: {
        // Proxy /osrm/* → http://127.0.0.1:5000/* in local dev (Docker OSRM).
        // Use 127.0.0.1 (not localhost) because Node on Windows resolves ::1 first.
        '/osrm': {
          target: 'http://127.0.0.1:5000',
          rewrite: (p) => p.replace(/^\/osrm/, ''),
          changeOrigin: true,
          configure(proxy) {
            proxy.on('proxyRes', (proxyRes, req) => {
              console.log(
                `\x1b[33m[osrm]\x1b[0m ${req.method} ${req.url.split('?')[0]} → ${proxyRes.statusCode}`
              );
            });
            proxy.on('error', (err, req) => {
              console.error(
                `\x1b[31m[osrm]\x1b[0m ${req.url.split('?')[0]} failed: ${err.code ?? err.message} — is the osrm-nigeria container running?`
              );
            });
          },
        },
      },
    },
  };
});
