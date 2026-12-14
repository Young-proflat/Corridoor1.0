// ─── DOM helpers ─────────────────────────────────────────────────────────────
import { createLogger } from './logger.js';

const log = createLogger('status');

export const $ = (id) => document.getElementById(id);

export function setStatus(msg, type = '') {
  const el = $('status');
  if (el) {
    el.textContent = msg;
    el.className = `status ${type}`.trim();
  }
  if (!msg) return;
  if (type === 'error') log.warn(msg);
  else log.info(msg);
}
