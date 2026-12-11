export const COOKIE_NAME = 'kion_study_session';
const ACTIVE_SESSIONS_KEY = 'study:active_sessions';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const DEFAULT_MAX_SESSIONS = 30;
const MAX_FAILS = 5;
const FAIL_WINDOW_SECONDS = 15 * 60; // 15 minutes

function getMaxSessions(env) {
  const n = parseInt(env?.STUDY_MAX_SESSIONS || String(DEFAULT_MAX_SESSIONS), 10);
  return Number.isFinite(n) && n >= 1 ? n : DEFAULT_MAX_SESSIONS;
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...extraHeaders,
    },
  });
}

async function sha256Bytes(input) {
  const data = new TextEncoder().encode(String(input ?? ''));
  const buf = await crypto.subtle.digest('SHA-256', data);
  return new Uint8Array(buf);
}

async function sha256Hex(input) {
  const bytes = await sha256Bytes(input);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(buf) {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    try {
      cookies[name] = decodeURIComponent(rawVal);
    } catch {
      cookies[name] = rawVal;
    }
  }
  return cookies;
}

async function deriveStudyKey(env) {
  const passcode = String(env?.STUDY_PASSCODE || '').trim();
  if (!passcode) return null;
  const pepper = String(env?.STUDY_SECRET || env?.IP_SALT || 'kion-study-hmac-v1');
  const keyMaterial = await sha256Bytes(`${pepper}:${passcode}`);
  return crypto.subtle.importKey(
    'raw',
    keyMaterial,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function createSessionToken(key, ttlSeconds = SESSION_TTL_SECONDS) {
  const issuedAt = Date.now();
  const expMs = issuedAt + ttlSeconds * 1000;
  const sid = crypto.randomUUID().replace(/-/g, '');
  const payload = `${expMs}.${sid}`;
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return {
    sid,
    issuedAt,
    expMs,
    token: `${payload}.${bytesToHex(sig)}`,
  };
}

async function getActiveSessionList(kv) {
  if (!kv) return [];
  const raw = await kv.get(ACTIVE_SESSIONS_KEY, { type: 'json' });
  const list = Array.isArray(raw) ? raw : [];
  const now = Date.now();
  return list.filter(
    (s) => s && typeof s.sid === 'string' && typeof s.expiresAt === 'number' && s.expiresAt > now
  );
}

async function registerActiveSession(kv, session, maxSessions) {
  if (!kv) return;
  const active = await getActiveSessionList(kv);
  const filtered = active.filter((s) => s.sid !== session.sid);
  filtered.push({
    sid: session.sid,
    issuedAt: session.issuedAt,
    expiresAt: session.expMs,
  });
  const bounded = filtered.slice(-maxSessions);
  await kv.put(ACTIVE_SESSIONS_KEY, JSON.stringify(bounded), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
}

async function removeActiveSession(kv, sid) {
  if (!kv || !sid) return;
  const active = await getActiveSessionList(kv);
  const updated = active.filter((s) => s.sid !== sid);
  if (updated.length !== active.length) {
    await kv.put(ACTIVE_SESSIONS_KEY, JSON.stringify(updated), {
      expirationTtl: SESSION_TTL_SECONDS,
    });
  }
}

export async function verifyStudySession(request, env) {
  const key = await deriveStudyKey(env);
  if (!key) return { ok: false, reason: 'unconfigured' };

  const cookies = parseCookies(request.headers.get('Cookie'));
  const token = cookies[COOKIE_NAME];
  if (!token) return { ok: false, reason: 'missing' };

  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'invalid' };
  const [expStr, sid, sigHex] = parts;

  if (!/^\d+$/.test(expStr) || !/^[0-9a-f]{16,64}$/i.test(sid)) {
    return { ok: false, reason: 'invalid' };
  }
  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    return { ok: false, reason: 'expired' };
  }

  const providedSig = hexToBytes(sigHex);
  if (!providedSig) return { ok: false, reason: 'invalid' };

  const payload = `${expStr}.${sid}`;
  const expectedBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  const expectedSig = new Uint8Array(expectedBuf);

  if (!timingSafeEqualBytes(providedSig, expectedSig)) {
    return { ok: false, reason: 'invalid' };
  }

  if (env?.CHAMBER_KV) {
    const active = await getActiveSessionList(env.CHAMBER_KV);
    const maxSessions = getMaxSessions(env);
    const tail = active.slice(-maxSessions);
    const found = tail.some((s) => s.sid === sid);
    if (!found) {
      return { ok: false, reason: 'evicted', sid };
    }
  }

  return { ok: true, exp: expMs, sid };
}

export function buildCookieHeader(value, maxAgeSeconds, request) {
  const isHttps = new URL(request.url).protocol === 'https:';
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function renderGateHtml({ configured, reason = 'missing', maxSessions = DEFAULT_MAX_SESSIONS }) {
  let initialStatus = '';
  let initialClass = 'gate-status';
  if (!configured) {
    initialClass = 'gate-status is-error';
    initialStatus = '書齋門禁口令尚未於伺服器配置（STUDY_PASSCODE）';
  } else if (reason === 'evicted') {
    initialClass = 'gate-status is-error';
    initialStatus = `此裝置席位已被後續登入替換（測試版同時限 ${maxSessions} 臺設備），請重新輸入口令入齋。`;
  } else if (reason === 'expired') {
    initialClass = 'gate-status is-error';
    initialStatus = '驗印憑證已過期，請重新輸入口令入齋。';
  }

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>書齋門禁 · 希音堂 KION</title>
  <meta name="robots" content="noindex, nofollow" />
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <meta name="theme-color" content="#f5eedf" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Noto+Sans+TC:wght@400;500&family=Noto+Serif+TC:wght@500;600;700&display=swap" rel="stylesheet" />
  <style>
    @font-face {
      font-family: "ClubSerifFallback";
      src: url("/assets/brand/fonts/NotoSerifTC-VF.ttf") format("truetype"),
           local("Noto Serif TC"),
           local("Source Han Serif TC");
      font-weight: 200 900;
      font-style: normal;
      font-display: swap;
    }
    :root {
      --bg-paper: #f5eedf;
      --ink: #161513;
      --ink-body: #2a2723;
      --ink-muted: #555049;
      --ink-subtle: #787066;
      --vermilion: #944432;
      --vermilion-soft: rgba(148, 68, 50, 0.1);
      --hairline: rgba(22, 21, 19, 0.22);
      --hairline-soft: rgba(22, 21, 19, 0.11);
      --font-serif: "Noto Serif TC", "ClubSerifFallback", "PMingLiU", Georgia, serif;
      --font-sans: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif;
      --font-en: "Inter", system-ui, -apple-system, sans-serif;
    }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html {
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      background-color: var(--bg-paper);
      background-image:
        radial-gradient(circle at 50% 30%, rgba(148, 68, 50, 0.04) 0%, rgba(22, 21, 19, 0.05) 100%),
        url("/assets/brand/zen-washi-tile.jpg");
      background-repeat: no-repeat, repeat;
      background-size: 100% 100%, 960px auto;
    }
    body {
      min-height: 100svh;
      font-family: var(--font-sans);
      color: var(--ink);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: clamp(22px, 3.5vw, 36px) clamp(20px, 5vw, 48px);
      max-width: 960px;
      margin: 0 auto;
    }
    .gate-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--hairline);
    }
    .brand-text {
      display: inline-flex;
      align-items: baseline;
      gap: 9px;
      text-decoration: none;
      color: var(--ink);
    }
    .brand-tc {
      font-family: var(--font-serif);
      font-size: 14px;
      font-weight: 600;
      letter-spacing: 0.16em;
    }
    .brand-en {
      font-family: var(--font-en);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.24em;
      color: var(--ink-muted);
    }
    .seal-tag {
      display: inline-block;
      padding: 1px 6px;
      border: 1px solid rgba(148, 68, 50, 0.45);
      border-radius: 2px;
      color: var(--vermilion);
      font-family: var(--font-serif);
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.12em;
    }
    .back-link {
      font-size: 12px;
      letter-spacing: 0.08em;
      color: var(--ink-muted);
      text-decoration: none;
      padding: 5px 12px;
      border: 1px solid var(--hairline-soft);
      border-radius: 999px;
      transition: color 0.2s ease, border-color 0.2s ease, background-color 0.2s ease;
    }
    .back-link:hover {
      color: var(--ink);
      border-color: var(--vermilion);
      background: var(--vermilion-soft);
    }
    .gate-main {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 36px 0;
    }
    .gate-card {
      width: 100%;
      max-width: 400px;
      padding: 36px 30px 32px;
      background: rgba(248, 243, 232, 0.72);
      backdrop-filter: blur(8px);
      border: 1px solid var(--hairline);
      box-shadow: 0 18px 40px rgba(22, 21, 19, 0.08);
      text-align: center;
    }
    .gate-title {
      margin-top: 14px;
      font-family: var(--font-serif);
      font-size: 21px;
      font-weight: 600;
      letter-spacing: 0.14em;
      color: var(--ink);
    }
    .gate-desc {
      margin-top: 10px;
      font-size: 12.5px;
      line-height: 1.7;
      color: var(--ink-muted);
      letter-spacing: 0.04em;
    }
    .gate-form {
      margin-top: 26px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .input-wrap {
      position: relative;
      display: flex;
      align-items: center;
    }
    .gate-input {
      width: 100%;
      height: 42px;
      padding: 0 42px 0 14px;
      border: 1px solid var(--hairline);
      border-radius: 2px;
      background: rgba(255, 255, 255, 0.56);
      font-family: var(--font-sans);
      font-size: 14px;
      letter-spacing: 0.14em;
      color: var(--ink);
      text-align: center;
      outline: none;
      transition: border-color 0.2s ease, background-color 0.2s ease;
    }
    .gate-input:focus {
      border-color: var(--vermilion);
      background: rgba(255, 255, 255, 0.85);
    }
    .toggle-vis {
      position: absolute;
      right: 8px;
      width: 28px;
      height: 28px;
      border: none;
      background: transparent;
      color: var(--ink-subtle);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .toggle-vis:hover { color: var(--ink); }
    .gate-submit {
      height: 42px;
      border: 1px solid var(--vermilion);
      border-radius: 2px;
      background: var(--vermilion);
      color: #f8f3e8;
      font-family: var(--font-serif);
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: 0.22em;
      cursor: pointer;
      transition: opacity 0.2s ease, transform 0.14s ease;
    }
    .gate-submit:hover:not(:disabled) { opacity: 0.92; }
    .gate-submit:active:not(:disabled) { transform: scale(0.99); }
    .gate-submit:disabled { opacity: 0.5; cursor: not-allowed; }
    .gate-status {
      min-height: 18px;
      margin-top: 4px;
      font-size: 12px;
      line-height: 1.5;
      color: var(--ink-muted);
    }
    .gate-status.is-error { color: #9e2a20; }
    .gate-status.is-ok { color: #2f5e3e; }
    .gate-footer {
      padding-top: 14px;
      border-top: 1px solid var(--hairline-soft);
      display: flex;
      justify-content: space-between;
      font-family: var(--font-en);
      font-size: 11px;
      letter-spacing: 0.14em;
      color: var(--ink-subtle);
    }
  </style>
</head>
<body>
  <header class="gate-header">
    <a class="brand-text" href="/">
      <span class="brand-tc">希音堂</span>
      <span class="brand-en">KION</span>
      <span class="seal-tag">書齋</span>
    </a>
    <a class="back-link" href="/">← 返回希音堂</a>
  </header>

  <main class="gate-main">
    <section class="gate-card" aria-label="書齋門禁驗證">
      <span class="seal-tag">會員測試齋</span>
      <h1 class="gate-title">書齋門禁</h1>
      <p class="gate-desc">此處收錄《Stereo Sound》俱樂部會刊與復刻藏書，<br />請輸入口令驗印入齋（同時支援 ${maxSessions} 臺設備在線）。</p>

      <form class="gate-form" id="gateForm">
        <div class="input-wrap">
          <input
            class="gate-input"
            id="passcodeInput"
            name="passcode"
            type="password"
            autocomplete="current-password"
            placeholder="請輸入書齋測試口令"
            ${configured ? '' : 'disabled'}
            required
            autofocus
          />
          <button class="toggle-vis" id="toggleVis" type="button" aria-label="顯示或隱藏口令" title="顯示/隱藏">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6">
              <path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z"/>
              <circle cx="12" cy="12" r="2.8"/>
            </svg>
          </button>
        </div>
        <button class="gate-submit" id="submitBtn" type="submit" ${configured ? '' : 'disabled'}>驗印入齋</button>
        <p class="${initialClass}" id="gateStatus" aria-live="polite">${initialStatus}</p>
      </form>
    </section>
  </main>

  <footer class="gate-footer">
    <span>希音堂 · KION</span>
    <span>大音希聲</span>
  </footer>

  <script>
    (() => {
      const form = document.getElementById('gateForm');
      const input = document.getElementById('passcodeInput');
      const btn = document.getElementById('submitBtn');
      const status = document.getElementById('gateStatus');
      const toggle = document.getElementById('toggleVis');

      if (toggle && input) {
        toggle.addEventListener('click', () => {
          input.type = input.type === 'password' ? 'text' : 'password';
        });
      }

      if (!form) return;
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const passcode = input.value;
        if (!passcode) return;

        btn.disabled = true;
        status.className = 'gate-status';
        status.textContent = '正在核驗口令…';

        try {
          const res = await fetch('/api/study-auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passcode }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            status.className = 'gate-status is-error';
            status.textContent = data.error || '驗證失敗，請重試。';
            btn.disabled = false;
            input.select();
            return;
          }

          status.className = 'gate-status is-ok';
          status.textContent = '驗印無誤，正在入齋…';
          const target = window.location.pathname === '/study'
            ? '/study/' + window.location.hash
            : window.location.href;
          window.location.replace(target);
        } catch {
          status.className = 'gate-status is-error';
          status.textContent = '網路連線異常，請重試。';
          btn.disabled = false;
        }
      });
    })();
  </script>
</body>
</html>`;
}

export async function onRequestGet({ request, env }) {
  const auth = await verifyStudySession(request, env);
  return jsonResponse({
    configured: Boolean(String(env?.STUDY_PASSCODE || '').trim()),
    authenticated: auth.ok,
    reason: auth.reason || null,
    maxSessions: getMaxSessions(env),
  });
}

export async function onRequestPost({ request, env }) {
  let payload = {};
  const ct = request.headers.get('Content-Type') || '';
  try {
    if (ct.includes('application/json')) {
      payload = await request.json();
    } else if (ct.includes('form')) {
      const fd = await request.formData();
      payload = {
        action: fd.get('action'),
        passcode: fd.get('passcode'),
      };
    }
  } catch {
    return jsonResponse({ error: '請求格式無效' }, 400);
  }

  if (payload?.action === 'logout') {
    const current = await verifyStudySession(request, env);
    if (current.sid && env?.CHAMBER_KV) {
      await removeActiveSession(env.CHAMBER_KV, current.sid);
    }
    return jsonResponse(
      { ok: true, authenticated: false },
      200,
      { 'Set-Cookie': buildCookieHeader('', 0, request) }
    );
  }

  const expected = String(env?.STUDY_PASSCODE || '').trim();
  if (!expected) {
    return jsonResponse({ error: '書齋門禁口令尚未於伺服器配置（STUDY_PASSCODE）。' }, 503);
  }

  const clientIp =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    '127.0.0.1';
  const rateSalt = String(env?.IP_SALT || 'kion-study-rate-v1');
  const failKey = `study_fail:${await sha256Hex(`${rateSalt}:${clientIp}`)}`;

  let failCount = 0;
  if (env.CHAMBER_KV) {
    const raw = await env.CHAMBER_KV.get(failKey);
    failCount = raw ? parseInt(raw, 10) || 0 : 0;
    if (failCount >= MAX_FAILS) {
      return jsonResponse({ error: '嘗試次數過多，請 15 分鐘後再試。' }, 429);
    }
  }

  const submitted = String(payload?.passcode || '').trim();
  const [subDigest, expDigest] = await Promise.all([
    sha256Bytes(submitted),
    sha256Bytes(expected),
  ]);

  if (!timingSafeEqualBytes(subDigest, expDigest)) {
    if (env.CHAMBER_KV) {
      await env.CHAMBER_KV.put(failKey, String(failCount + 1), {
        expirationTtl: FAIL_WINDOW_SECONDS,
      });
    }
    return jsonResponse({ error: '書齋口令有誤，請再確認。' }, 401);
  }

  if (env.CHAMBER_KV && failCount > 0) {
    await env.CHAMBER_KV.delete(failKey);
  }

  const maxSessions = getMaxSessions(env);
  const key = await deriveStudyKey(env);
  const session = await createSessionToken(key, SESSION_TTL_SECONDS);

  if (env.CHAMBER_KV) {
    await registerActiveSession(env.CHAMBER_KV, session, maxSessions);
  }

  return jsonResponse(
    { ok: true, authenticated: true, maxSessions },
    200,
    { 'Set-Cookie': buildCookieHeader(session.token, SESSION_TTL_SECONDS, request) }
  );
}

export async function onRequestDelete({ request, env }) {
  const current = await verifyStudySession(request, env);
  if (current.sid && env?.CHAMBER_KV) {
    await removeActiveSession(env.CHAMBER_KV, current.sid);
  }
  return jsonResponse(
    { ok: true, authenticated: false },
    200,
    { 'Set-Cookie': buildCookieHeader('', 0, request) }
  );
}
