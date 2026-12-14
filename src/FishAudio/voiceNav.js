// ─── Voice navigation orchestrator: listen → intent → OSRM trigger ─────────────
import { createVoiceListener } from './listen.js';
import { parseVoiceIntent, unrecognizedVoiceHint, POI_LABELS } from './intents.js';

const TRIGGER_COOLDOWN_MS = 2500;

/**
 * Wire Fish Audio listening to navigation actions via callbacks from main.js.
 * @param {{
 *   onStatus?: (msg:string, type?:string) => void,
 *   onTranscript?: (text:string, isFinal:boolean) => void,
 *   onListeningChange?: (active:boolean) => void,
 *   onRoute?: (intent:object) => Promise<void>,
 *   onEmergency?: (intent:object) => Promise<void>,
 *   onLiveNav?: () => Promise<void>,
 *   onStopLiveNav?: () => void,
 * }} handlers
 */
export function createVoiceNavigator(handlers) {
  let lastTriggerAt = 0;
  let lastTriggeredText = '';
  let lastUnrecognizedText = '';
  let busy = false;

  const listener = createVoiceListener({
    onStatus: (msg) => handlers.onStatus?.(msg, ''),
    onError: (err) => handlers.onStatus?.(err.message, 'error'),
    onStop: () => handlers.onListeningChange?.(false),
    onTranscript: async ({ transcript, isFinal }) => {
      handlers.onTranscript?.(transcript, isFinal);
      if (!isFinal || busy) return;

      const intent = parseVoiceIntent(transcript);
      if (!intent) {
        if (transcript !== lastUnrecognizedText) {
          lastUnrecognizedText = transcript;
          handlers.onStatus?.(unrecognizedVoiceHint(), 'error');
        }
        return;
      }

      const isEmergency = intent.urgency === 'emergency' || intent.action === 'emergencyNearest';
      const now = Date.now();

      if (
        !isEmergency &&
        transcript === lastTriggeredText &&
        now - lastTriggerAt < TRIGGER_COOLDOWN_MS
      ) {
        return;
      }

      lastTriggerAt = now;
      lastTriggeredText = transcript;
      lastUnrecognizedText = '';
      busy = true;

      try {
        if (intent.action === 'emergencyNearest') {
          const label = POI_LABELS[intent.poiType] ?? intent.poiType;
          handlers.onStatus?.(`Emergency — routing to nearest ${label}…`, 'error');
          await handlers.onEmergency?.(intent);
        } else if (intent.action === 'route') {
          handlers.onStatus?.(`Heard: "${transcript}"`, 'success');
          await handlers.onRoute?.(intent);
        } else if (intent.action === 'liveNav') {
          handlers.onStatus?.('Starting live navigation…', '');
          await handlers.onLiveNav?.();
        } else if (intent.action === 'stopLiveNav') {
          handlers.onStopLiveNav?.();
          handlers.onStatus?.('Live navigation stopped.', '');
        }
      } catch (err) {
        handlers.onStatus?.(err.message ?? 'Voice command failed.', 'error');
        console.error('[VoiceNav]', err);
      } finally {
        busy = false;
      }
    },
  });

  return {
    async start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone access is not supported in this browser.');
      }
      await listener.start();
      handlers.onListeningChange?.(true);
    },
    stop() {
      listener.stop();
      handlers.onListeningChange?.(false);
      handlers.onTranscript?.('', false);
      lastUnrecognizedText = '';
    },
    isListening: () => listener.isActive(),
  };
}
