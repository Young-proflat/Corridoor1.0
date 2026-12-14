function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function readGoogleApiKey(env) {
  return (
    env.GOOGLE_API_KEY ||
    env.VITE_GOOGLE_MAPS_KEY ||
    env.VITE_GOOGLE_API_KEY ||
    ''
  ).trim();
}

const MAX_AUDIO_BODY_BYTES = 12 * 1024 * 1024; // 12 MB JSON payload limit

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_AUDIO_BODY_BYTES) {
        reject(Object.assign(new Error('Audio payload too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

export async function handleVoiceTranscribe(req, res, env = process.env) {
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const apiKey = (env.OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  if (!apiKey) {
    sendJson(res, 503, {
      error: 'OPENROUTER_API_KEY is not set in environment variables.',
    });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, err?.status ?? 400, { error: err?.message ?? 'Invalid request body.' });
    return;
  }

  const audioData = typeof body?.data === 'string' ? body.data.trim() : '';
  const format = typeof body?.format === 'string' && body.format.trim() ? body.format.trim() : 'wav';
  if (!audioData) {
    sendJson(res, 400, { error: 'Missing base64 audio data.' });
    return;
  }

  const model =
    (env.OPENROUTER_VOICE_MODEL || process.env.OPENROUTER_VOICE_MODEL || '').trim() ||
    'fish-audio/transcribe-2-pro:free';
  const referer =
    (env.OPENROUTER_SITE_URL || process.env.OPENROUTER_SITE_URL || '').trim() ||
    'https://korridor.vercel.app';

  try {
    const orRes = await fetch('https://openrouter.ai/api/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': referer,
        'X-OpenRouter-Title': 'Korridor',
      },
      body: JSON.stringify({
        model,
        input_audio: {
          data: audioData,
          format,
        },
      }),
      signal: AbortSignal.timeout(25000),
    });

    const raw = await orRes.text();
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }

    if (!orRes.ok) {
      sendJson(res, orRes.status, {
        error:
          parsed?.error?.message ??
          parsed?.message ??
          `Voice transcription failed (HTTP ${orRes.status}).`,
      });
      return;
    }

    const text = String(parsed?.text ?? '')
      .replace(/<\|[^|]*\|>/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    sendJson(res, 200, { text });
  } catch (err) {
    const reason =
      err?.name === 'TimeoutError'
        ? 'timed out after 25s'
        : err?.cause?.code ?? err?.message ?? 'unknown error';
    console.error(`[api] OpenRouter transcription failed: ${reason}`);
    sendJson(res, 502, { error: `Voice transcription request failed (${reason}).` });
  }
}

export async function handleGoogleGeocode(req, res, env = process.env) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const apiKey = readGoogleApiKey(env);
  if (!apiKey) {
    sendJson(res, 503, { error: 'Google API key not configured.' });
    return;
  }

  const url = new URL(req.url ?? '/', 'http://localhost');
  const q = (url.searchParams.get('q') ?? '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 5) || 5, 1), 10);

  if (q.length < 2) {
    sendJson(res, 400, { error: 'Query too short.' });
    return;
  }

  try {
    const params = new URLSearchParams({
      address: q,
      key: apiKey,
      region: 'ng',
      components: 'country:NG',
    });
    const gRes = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`);
    const data = await gRes.json();

    if (data.status === 'REQUEST_DENIED') {
      sendJson(res, 403, {
        error:
          data.error_message ??
          'Geocoding API denied — enable Geocoding API at console.cloud.google.com/apis/library/geocoding-backend.googleapis.com',
        activationUrl:
          'https://console.cloud.google.com/apis/library/geocoding-backend.googleapis.com',
      });
      return;
    }

    if (data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
      sendJson(res, 502, {
        error: data.error_message ?? `Google geocoder status: ${data.status}`,
      });
      return;
    }

    const results = (data.results ?? []).slice(0, limit).map((r) => ({
      lon: r.geometry.location.lng,
      lat: r.geometry.location.lat,
      displayName: r.formatted_address,
    }));

    sendJson(res, 200, results);
  } catch {
    sendJson(res, 502, { error: 'Google geocoder request failed.' });
  }
}

export async function handleNominatimSearch(req, res, env = process.env) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const incoming = new URL(req.url ?? '/', 'http://localhost');
  const target = new URL('https://nominatim.openstreetmap.org/search');
  target.search = incoming.search;

  const userAgent =
    (env.NOMINATIM_USER_AGENT || process.env.NOMINATIM_USER_AGENT || '').trim() ||
    'Korridor/1.0 (https://github.com; web-navigation)';

  try {
    const nRes = await fetch(target.toString(), {
      headers: {
        Accept: 'application/json',
        'User-Agent': userAgent,
      },
      signal: AbortSignal.timeout(8000),
    });
    const body = await nRes.text();
    res.statusCode = nRes.status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(body);
  } catch (err) {
    const reason =
      err?.name === 'TimeoutError'
        ? 'timed out after 8s'
        : err?.cause?.code ?? err?.message ?? 'unknown error';
    console.error(`[api] Nominatim upstream failed: ${reason}`);
    sendJson(res, 502, {
      error: `Nominatim geocoder unreachable (${reason}).`,
    });
  }
}
