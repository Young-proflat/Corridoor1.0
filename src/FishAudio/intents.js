// ─── Voice command → navigation intent ───────────────────────────────────────

const ORIGIN_HERE =
  /\b(my location|current location|where i am|from here|here)\b/i;

const STOP_NAV =
  /\b(stop|end|cancel|quit)\b.*\b(nav(igation)?|routing|directions|live nav)\b/i;

const START_NAV =
  /\b(start|begin|enable|turn on)\b.*\b(live )?(nav(igation)?|tracking|directions)\b/i;

const URGENCY =
  /\b(emergency|urgent|urgently|help me|help|ambulance|relapse|crisis|911|112|danger)\b/i;

const POI_PATTERNS = {
  hospital: /\b(hospital|hospitals|clinic|clinics|medical centre|medical center|er|e\.r\.|emergency room)\b/i,
  pharmacy: /\b(pharmacy|pharmacies|chemist|chemists|drugstore)\b/i,
  police: /\b(police station|police)\b/i,
};

const NEAREST_POI =
  /\b(?:nearest|closest)\s+(?:\w+\s+){0,2}?(hospital|clinic|pharmacy|chemist|police)\b/i;

const FIND_POI =
  /\b(?:find|get)\s+(?:me\s+)?(?:to\s+)?(?:the\s+)?(?:nearest|closest|a)\s+(hospital|clinic|pharmacy|chemist|police)\b/i;

const ROUTE_PATTERNS = [
  /\b(?:from|starting at)\s+(.+?)\s+(?:to|towards|toward)\s+(.+)/i,
  /\b(?:navigate|route|drive|go|take me|direct me|head)\s+(?:me\s+)?(?:to|towards|toward)\s+(.+)/i,
  /\b(?:i need(?: to)? (?:go|get) to|find me|get me to|need)\s+(?:the\s+)?(.+)/i,
];

/** Human-readable label for POI type. */
export const POI_LABELS = {
  hospital: 'hospital',
  pharmacy: 'pharmacy',
  police: 'police station',
};

function cleanPlace(text) {
  return text
    .replace(/\b(please|thanks|thank you|now|asap|right now|immediately)\b.*$/i, '')
    .replace(/\band\s+(start|begin)\s+(live\s+)?(nav(igation)?|tracking)\b.*$/i, '')
    .trim();
}

function normalizeOrigin(text) {
  const t = cleanPlace(text);
  if (ORIGIN_HERE.test(t)) return 'gps';
  return t;
}

function detectPoiType(text) {
  if (POI_PATTERNS.pharmacy.test(text)) return 'pharmacy';
  if (POI_PATTERNS.police.test(text)) return 'police';
  if (POI_PATTERNS.hospital.test(text)) return 'hospital';
  return 'hospital';
}

function mentionsPoi(text) {
  return Object.values(POI_PATTERNS).some((re) => re.test(text));
}

function isEmergencyUtterance(text) {
  return (
    URGENCY.test(text) ||
    NEAREST_POI.test(text) ||
    FIND_POI.test(text) ||
    (/\b(?:nearest|closest)\b/i.test(text) && mentionsPoi(text))
  );
}

/**
 * Parse a final speech transcript into a navigation intent.
 * @param {string} transcript
 * @returns {{
 *   action: string,
 *   origin?: string,
 *   destination?: string,
 *   poiType?: string,
 *   urgency?: string,
 *   startLiveNav?: boolean,
 * } | null}
 */
export function parseVoiceIntent(transcript) {
  const raw = transcript.trim();
  if (!raw) return null;

  const text = raw.toLowerCase();

  if (STOP_NAV.test(text) || /\bstop live nav\b/i.test(text)) {
    return { action: 'stopLiveNav' };
  }

  if (START_NAV.test(text) && !ROUTE_PATTERNS.some((p) => p.test(raw))) {
    return { action: 'liveNav' };
  }

  // Emergency / nearest POI — checked before generic routing.
  if (isEmergencyUtterance(text)) {
    return {
      action: 'emergencyNearest',
      poiType: detectPoiType(text),
      origin: 'gps',
      urgency: 'emergency',
      startLiveNav: true,
    };
  }

  const startLiveNav =
    /\b(and\s+)?(start|begin)\s+(live\s+)?(nav(igation)?|tracking)\b/i.test(text) ||
    URGENCY.test(text);

  const fromTo = raw.match(ROUTE_PATTERNS[0]);
  if (fromTo) {
    return {
      action: 'route',
      origin: normalizeOrigin(fromTo[1]),
      destination: cleanPlace(fromTo[2]),
      startLiveNav,
      urgency: URGENCY.test(text) ? 'emergency' : 'normal',
    };
  }

  const toOnly = raw.match(ROUTE_PATTERNS[1]);
  if (toOnly) {
    return {
      action: 'route',
      destination: cleanPlace(toOnly[1]),
      startLiveNav: startLiveNav || URGENCY.test(text),
      urgency: URGENCY.test(text) ? 'emergency' : 'normal',
    };
  }

  const loose = raw.match(ROUTE_PATTERNS[2]);
  if (loose) {
    const dest = cleanPlace(loose[1]);
    if (dest.length >= 3) {
      return {
        action: 'route',
        destination: dest,
        startLiveNav: startLiveNav || URGENCY.test(text),
        urgency: URGENCY.test(text) ? 'emergency' : 'normal',
      };
    }
  }

  return null;
}

/** Hint shown when speech was heard but no intent matched. */
export function unrecognizedVoiceHint() {
  return (
    'Command not recognized. Try: "Navigate to Victoria Island", ' +
    '"From Ikeja to Lekki", or "Emergency nearest hospital".'
  );
}
