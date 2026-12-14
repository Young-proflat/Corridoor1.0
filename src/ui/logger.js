// ─── Namespaced debug logger ─────────────────────────────────────────────────
// Enabled automatically in `npm run dev`. In production builds, enable it with
// `?debug=1` in the URL, or run `localStorage.setItem('korridor:debug','1')` in
// DevTools and reload. Warnings and errors are always printed.

const STORAGE_KEY = 'korridor:debug';

function computeEnabled() {
  if (import.meta.env.DEV) return true;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has('debug')) {
      const on = params.get('debug') !== '0';
      localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
      return on;
    }
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

const enabled = computeEnabled();

const COLORS = {
  app: '#3b82f6',
  basemap: '#a855f7',
  geocode: '#14b8a6',
  routing: '#f59e0b',
  location: '#22c55e',
  voice: '#ec4899',
  status: '#64748b',
  error: '#ef4444',
};

export function isDebugEnabled() {
  return enabled;
}

/**
 * @param {string} ns  Namespace shown in the prefix, e.g. 'routing'.
 */
export function createLogger(ns) {
  const color = COLORS[ns] ?? '#94a3b8';
  const prefix = [`%c[Korridor:${ns}]`, `color:${color};font-weight:bold`];

  return {
    debug: (...args) => enabled && console.debug(...prefix, ...args),
    info: (...args) => enabled && console.info(...prefix, ...args),
    warn: (...args) => console.warn(...prefix, ...args),
    error: (...args) => console.error(...prefix, ...args),
    /** Time an async operation and log its duration + outcome. */
    async time(label, fn) {
      const t0 = performance.now();
      try {
        const out = await fn();
        if (enabled) {
          console.info(...prefix, `${label} ✓ ${Math.round(performance.now() - t0)} ms`);
        }
        return out;
      } catch (err) {
        console.warn(
          ...prefix,
          `${label} ✗ ${Math.round(performance.now() - t0)} ms —`,
          err?.message ?? err
        );
        throw err;
      }
    },
  };
}

let globalInstalled = false;

/** Surface uncaught errors / rejected promises with a clear prefix. */
export function installGlobalErrorLogging() {
  if (globalInstalled) return;
  globalInstalled = true;
  const log = createLogger('error');
  window.addEventListener('error', (e) => {
    log.error('Uncaught error:', e.error ?? e.message, `(${e.filename}:${e.lineno})`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    log.error('Unhandled promise rejection:', e.reason);
  });
}
