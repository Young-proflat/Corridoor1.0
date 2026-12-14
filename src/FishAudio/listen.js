// ─── Browser mic → WAV → /api/voice/transcribe (OpenRouter / Fish Audio) ─────
import { createLogger } from '../ui/logger.js';

const log = createLogger('voice');

const TRANSCRIBE_URL = '/api/voice/transcribe';
const TARGET_SAMPLE_RATE = 16000;
const SPEECH_RMS_THRESHOLD = 0.012;
const SILENCE_STOP_MS = 1200; // pause after speaking → stop mic & send
const NO_SPEECH_TIMEOUT_MS = 6000; // auto-turn off mic if user doesn't speak
const MIN_SPEECH_FRAMES = 2;
const MIN_AUDIO_SECONDS = 0.35;
const MAX_UTTERANCE_SECONDS = 20;
const PRE_ROLL_CHUNKS = 3; // keep ~0.5s before speech starts so first word isn't clipped

function cleanTranscript(raw) {
  return String(raw ?? '')
    .replace(/<\|[^|]*\|>/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function downsample(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.round(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    out[i] = input[Math.floor(i * ratio)] ?? 0;
  }
  return out;
}

function rmsLevel(float32) {
  let sum = 0;
  for (let i = 0; i < float32.length; i++) {
    sum += float32[i] * float32[i];
  }
  return Math.sqrt(sum / Math.max(float32.length, 1));
}

function floatToInt16(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

/** Encode mono 16-bit PCM chunks into a standard RIFF/WAVE ArrayBuffer. */
function encodeWav(chunks, sampleRate) {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;

  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) {
      view.setInt16(offset, c[i], true);
      offset += 2;
    }
  }
  return buffer;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function transcribeWav(base64Audio) {
  const t0 = performance.now();
  log.info(`sending WAV (${Math.round((base64Audio.length * 3) / 4 / 1024)} KB) to ${TRANSCRIBE_URL}`);

  const res = await fetch(TRANSCRIBE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: base64Audio, format: 'wav' }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    log.error(`transcription failed HTTP ${res.status}`, data);
    throw new Error(
      data.error ?? `Voice service unavailable (HTTP ${res.status}). Check your connection and try again.`
    );
  }

  const text = cleanTranscript(data.text);
  log.info(`transcribed in ${Math.round(performance.now() - t0)} ms:`, text || '(empty)');
  return text;
}

/**
 * Live speech listener: captures mic PCM, auto-turns off if silent, or
 * turns off mic and sends WAV to /api/voice/transcribe as soon as speech ends.
 * @param {{
 *   onTranscript?: (p:{ transcript:string, isFinal:boolean }) => void,
 *   onStatus?: (msg:string) => void,
 *   onError?: (err:Error) => void,
 *   onStop?: () => void,
 * }} handlers
 */
export function createVoiceListener(handlers = {}) {
  let mediaStream = null;
  let audioContext = null;
  let processor = null;
  let noSpeechTimer = null;
  let active = false;
  let transcribing = false;

  let chunks = [];
  let totalSamples = 0;
  let speechFrames = 0;
  let speechDetected = false;
  let lastSpeechAt = 0;

  const emit = (fn, ...args) => handlers[fn]?.(...args);

  function resetBuffer() {
    chunks = [];
    totalSamples = 0;
    speechFrames = 0;
    speechDetected = false;
    lastSpeechAt = 0;
  }

  function releaseMic() {
    active = false;
    if (noSpeechTimer) {
      clearTimeout(noSpeechTimer);
      noSpeechTimer = null;
    }
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
      processor = null;
    }
    if (audioContext) {
      audioContext.close().catch(() => {});
      audioContext = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    emit('onStop');
  }

  async function flushAndTranscribe() {
    if (transcribing || !speechDetected || totalSamples < TARGET_SAMPLE_RATE * MIN_AUDIO_SECONDS) {
      resetBuffer();
      return;
    }

    const captured = chunks;
    resetBuffer();
    // Turn off mic immediately once speaking ends and send begins.
    releaseMic();
    transcribing = true;
    emit('onStatus', 'Transcribing speech…');

    try {
      const wavBuffer = encodeWav(captured, TARGET_SAMPLE_RATE);
      const base64 = arrayBufferToBase64(wavBuffer);
      const text = await transcribeWav(base64);
      if (text) {
        emit('onTranscript', { transcript: text, isFinal: true });
      } else {
        emit('onStatus', 'Didn’t catch that — click Voice navigate and try again.');
      }
    } catch (err) {
      emit('onError', err instanceof Error ? err : new Error(String(err)));
    } finally {
      transcribing = false;
    }
  }

  async function start() {
    if (active || transcribing) return;

    emit('onStatus', 'Requesting microphone…');
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        channelCount: 1,
      },
    });

    resetBuffer();
    audioContext = new AudioContext();
    const sourceRate = audioContext.sampleRate;
    log.info(`mic capture: ${sourceRate} Hz → ${TARGET_SAMPLE_RATE} Hz WAV (Fish Audio)`);

    const source = audioContext.createMediaStreamSource(mediaStream);
    processor = audioContext.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (e) => {
      if (!active || transcribing) return;
      const channel = e.inputBuffer.getChannelData(0);
      const resampled = downsample(channel, sourceRate, TARGET_SAMPLE_RATE);
      const pcm = floatToInt16(resampled);
      const rms = rmsLevel(resampled);
      const now = Date.now();

      if (rms >= SPEECH_RMS_THRESHOLD) {
        speechFrames += 1;
        lastSpeechAt = now;
        if (!speechDetected && speechFrames >= MIN_SPEECH_FRAMES) {
          speechDetected = true;
          if (noSpeechTimer) {
            clearTimeout(noSpeechTimer);
            noSpeechTimer = null;
          }
          emit('onStatus', 'Hearing you…');
        }
      } else if (!speechDetected) {
        speechFrames = 0;
      }

      chunks.push(pcm);
      totalSamples += pcm.length;

      // Before speech starts, keep only a short pre-roll window so we don't send dead air.
      if (!speechDetected && chunks.length > PRE_ROLL_CHUNKS) {
        const dropped = chunks.shift();
        totalSamples -= dropped.length;
      }

      const elapsedSec = totalSamples / TARGET_SAMPLE_RATE;
      if (
        (speechDetected && now - lastSpeechAt >= SILENCE_STOP_MS) ||
        elapsedSec >= MAX_UTTERANCE_SECONDS
      ) {
        flushAndTranscribe();
      }
    };

    source.connect(processor);
    processor.connect(audioContext.destination);
    active = true;

    // Auto-turn off mic if no speech is detected within NO_SPEECH_TIMEOUT_MS.
    noSpeechTimer = setTimeout(() => {
      if (active && !speechDetected) {
        log.info('No speech detected — turning mic off automatically');
        resetBuffer();
        releaseMic();
        emit('onStatus', 'Mic turned off (no speech detected).');
      }
    }, NO_SPEECH_TIMEOUT_MS);

    emit('onStatus', 'Listening — speak a destination');
  }

  function stop() {
    if (!active) return;
    const shouldTranscribe = speechDetected && totalSamples >= TARGET_SAMPLE_RATE * MIN_AUDIO_SECONDS;
    if (shouldTranscribe) {
      flushAndTranscribe();
    } else {
      resetBuffer();
      releaseMic();
    }
  }

  return {
    start,
    stop,
    isActive: () => active,
  };
}
