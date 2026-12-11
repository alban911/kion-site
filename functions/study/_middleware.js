import {
  verifyStudySession,
  renderGateHtml,
  buildCookieHeader,
} from '../api/study-auth.js';

function isHtmlEntryRequest(request, pathname) {
  if (
    pathname === '/study' ||
    pathname === '/study/' ||
    pathname === '/study/index.html'
  ) {
    return true;
  }
  const accept = request.headers.get('Accept') || '';
  return accept.includes('text/html') && !/\.[a-z0-9]{2,5}$/i.test(pathname);
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const auth = await verifyStudySession(request, env);

  if (!auth.ok) {
    const maxSessions = Math.max(
      1,
      parseInt(env?.STUDY_MAX_SESSIONS || '30', 10) || 30
    );
    const headers = new Headers({
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      Vary: 'Cookie',
    });

    if (auth.reason === 'evicted' || auth.reason === 'expired' || auth.reason === 'invalid') {
      headers.set('Set-Cookie', buildCookieHeader('', 0, request));
    }

    if (isHtmlEntryRequest(request, url.pathname)) {
      const configured = auth.reason !== 'unconfigured';
      headers.set('Content-Type', 'text/html; charset=utf-8');
      return new Response(
        renderGateHtml({ configured, reason: auth.reason, maxSessions }),
        {
          status: configured ? 401 : 503,
          headers,
        }
      );
    }

    headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(
      JSON.stringify({
        error:
          auth.reason === 'unconfigured'
            ? '書齋門禁口令尚未配置'
            : auth.reason === 'evicted'
              ? '此裝置席位已被後續登入替換'
              : '書齋門禁未解鎖',
        reason: auth.reason,
      }),
      {
        status: auth.reason === 'unconfigured' ? 503 : 401,
        headers,
      }
    );
  }

  const res = await next();
  const outHeaders = new Headers(res.headers);
  const isMedia = /\.(webp|png|jpe?g|svg|woff2?|ttf)$/i.test(url.pathname);
  outHeaders.set(
    'Cache-Control',
    isMedia ? 'private, max-age=300' : 'private, no-store'
  );
  outHeaders.set('X-Robots-Tag', 'noindex, nofollow');
  outHeaders.append('Vary', 'Cookie');

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: outHeaders,
  });
}
