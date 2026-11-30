const MAX_TRACKS = 5;
const MAX_BYTES = 3 * 1024 * 1024; // 3 MB
const TTL_SECONDS = 86400; // 24 hours
const PLAYLIST_KEY = 'playlist:v1';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function detectAudioFormat(bytes) {
  if (bytes.length < 12) return null;

  // Reject OGG explicitly
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    return { error: '不支援 OGG 格式，請上傳 MP3 或 M4A (AAC) 音頻。' };
  }

  // MP3: ID3v2 tag ("ID3")
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return { ext: 'mp3', mime: 'audio/mpeg' };
  }

  // MP3: MPEG-1/2 Layer III frame sync (0xFF 0xFB / 0xF3 / 0xF2 / 0xFA)
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    const layer = (bytes[1] >> 1) & 0x03;
    // layer === 1 means Layer III (MP3)
    if (layer === 1) {
      return { ext: 'mp3', mime: 'audio/mpeg' };
    }
  }

  // M4A / MP4 audio: "ftyp" at offset 4..7
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    const allowedBrands = new Set(['M4A ', 'M4B ', 'mp42', 'isom', 'iso2', 'AAC ']);
    if (allowedBrands.has(brand)) {
      return { ext: 'm4a', mime: 'audio/mp4' };
    }
  }

  return null;
}

async function sha256Hex(input) {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function verifyTurnstile(secret, token, ip) {
  if (!secret) return true; // Allows local dev when TURNSTILE_SECRET is unset
  if (!token) return false;

  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);

  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
  });
  if (!res.ok) return false;
  const outcome = await res.json();
  return Boolean(outcome.success);
}

async function getActivePlaylist(kv) {
  const raw = await kv.get(PLAYLIST_KEY, { type: 'json' });
  const list = Array.isArray(raw) ? raw : [];
  const now = Date.now();
  const active = list.filter((item) => item && typeof item.expiresAt === 'number' && item.expiresAt > now);
  if (active.length !== list.length) {
    await kv.put(PLAYLIST_KEY, JSON.stringify(active), { expirationTtl: TTL_SECONDS });
  }
  return active;
}

function sanitizeText(str, maxLen) {
  return String(str || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export async function onRequestGet({ env }) {
  if (!env.CHAMBER_KV) {
    return jsonResponse({ error: 'KV 未綁定 (CHAMBER_KV)' }, 500);
  }
  const tracks = await getActivePlaylist(env.CHAMBER_KV);
  return jsonResponse({
    tracks,
    maxTracks: MAX_TRACKS,
    maxBytes: MAX_BYTES,
    ttlSeconds: TTL_SECONDS,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
  });
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (!env.CHAMBER_KV) {
    return jsonResponse({ error: 'KV 未綁定 (CHAMBER_KV)' }, 500);
  }

  const contentType = request.headers.get('content-type') || '';
  if (!contentType.includes('multipart/form-data')) {
    return jsonResponse({ error: '請求格式須為 multipart/form-data' }, 400);
  }

  let formData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse({ error: '無法解析上傳表單' }, 400);
  }

  const clientIp =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    '127.0.0.1';

  // 1. Turnstile verification
  const turnstileToken = formData.get('cf-turnstile-response');
  const humanOk = await verifyTurnstile(env.TURNSTILE_SECRET, turnstileToken, clientIp);
  if (!humanOk) {
    return jsonResponse({ error: '人機驗證未通過，請重試。' }, 403);
  }

  // 2. Per-IP 24h rate limit
  const salt = env.IP_SALT || 'kion-pavilion-chamber';
  const ipHash = await sha256Hex(`${salt}:${clientIp}`);
  const ipKey = `ip:${ipHash}`;
  const existingIp = await env.CHAMBER_KV.get(ipKey);
  if (existingIp) {
    return jsonResponse(
      { error: '每個 IP 每 24 小時僅可留聲 1 首，請明日再來。' },
      429
    );
  }

  // 3. File validation (<= 3MB, MP3/M4A only, no OGG)
  const file = formData.get('file');
  if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
    return jsonResponse({ error: '請選擇要上傳的音頻檔案。' }, 400);
  }

  if (file.size <= 0 || file.size > MAX_BYTES) {
    return jsonResponse({ error: '檔案大小須在 3 MB 以內。' }, 413);
  }

  const buffer = await file.arrayBuffer();
  if (buffer.byteLength <= 0 || buffer.byteLength > MAX_BYTES) {
    return jsonResponse({ error: '檔案大小須在 3 MB 以內。' }, 413);
  }

  const bytes = new Uint8Array(buffer);
  const detected = detectAudioFormat(bytes);
  if (!detected) {
    return jsonResponse({ error: '僅支援 MP3 或 M4A (AAC) 音頻格式。' }, 415);
  }
  if (detected.error) {
    return jsonResponse({ error: detected.error }, 415);
  }

  // 4. Metadata sanitization
  const rawName = sanitizeText(file.name?.replace(/\.[^.]+$/, ''), 48);
  const title = sanitizeText(formData.get('title'), 48) || rawName || '無題留聲';
  const note = sanitizeText(formData.get('note'), 72);

  const id = crypto.randomUUID();
  const now = Date.now();
  const newTrack = {
    id,
    title,
    note,
    ext: detected.ext,
    mime: detected.mime,
    size: buffer.byteLength,
    createdAt: now,
    expiresAt: now + TTL_SECONDS * 1000,
  };

  // 5. Store audio + IP lock in KV with 24h TTL
  await Promise.all([
    env.CHAMBER_KV.put(`track:${id}`, buffer, {
      expirationTtl: TTL_SECONDS,
      metadata: { mime: detected.mime, ext: detected.ext },
    }),
    env.CHAMBER_KV.put(ipKey, id, { expirationTtl: TTL_SECONDS }),
  ]);

  // 6. FIFO rolling eviction (keep newest 5 tracks)
  const active = await getActivePlaylist(env.CHAMBER_KV);
  const updated = [...active, newTrack];
  let evicted = [];
  if (updated.length > MAX_TRACKS) {
    const excess = updated.length - MAX_TRACKS;
    evicted = updated.slice(0, excess);
    updated.splice(0, excess);
  }

  await env.CHAMBER_KV.put(PLAYLIST_KEY, JSON.stringify(updated), {
    expirationTtl: TTL_SECONDS,
  });

  if (evicted.length > 0 && typeof waitUntil === 'function') {
    waitUntil(
      Promise.all(evicted.map((old) => env.CHAMBER_KV.delete(`track:${old.id}`)))
    );
  }

  return jsonResponse({ track: newTrack, tracks: updated }, 201);
}

export async function onRequestDelete({ request, env }) {
  if (!env.CHAMBER_KV || !env.ADMIN_KEY) {
    return jsonResponse({ error: '未配置管理員密鑰' }, 403);
  }
  const auth = request.headers.get('Authorization') || '';
  if (auth !== `Bearer ${env.ADMIN_KEY}`) {
    return jsonResponse({ error: '無權限' }, 401);
  }

  const url = new URL(request.url);
  const id = url.searchParams.get('id');
  if (!id) {
    return jsonResponse({ error: '缺少 id 參數' }, 400);
  }

  const active = await getActivePlaylist(env.CHAMBER_KV);
  const filtered = active.filter((t) => t.id !== id);
  await Promise.all([
    env.CHAMBER_KV.delete(`track:${id}`),
    env.CHAMBER_KV.put(PLAYLIST_KEY, JSON.stringify(filtered), {
      expirationTtl: TTL_SECONDS,
    }),
  ]);

  return jsonResponse({ deleted: id, tracks: filtered });
}
