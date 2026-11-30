export async function onRequestGet({ params, request, env }) {
  if (!env.CHAMBER_KV) {
    return new Response('KV not bound', { status: 500 });
  }

  const id = params.id;
  if (!id || !/^[0-9a-f-]{8,64}$/i.test(id)) {
    return new Response('Invalid track id', { status: 400 });
  }

  const { value, metadata } = await env.CHAMBER_KV.getWithMetadata(`track:${id}`, {
    type: 'arrayBuffer',
  });

  if (!value) {
    return new Response('Track expired or not found', { status: 404 });
  }

  const mime = metadata?.mime || 'audio/mpeg';
  const total = value.byteLength;
  const baseHeaders = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    'Cache-Control': 'public, max-age=3600',
  };

  // Support HTTP Range requests (required for iOS/macOS Safari audio playback)
  const range = request.headers.get('Range');
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }
    const start = match[1] ? parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
    if (isNaN(start) || isNaN(end) || start > end || start >= total) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }

    const slice = value.slice(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': String(slice.byteLength),
      },
    });
  }

  return new Response(value, {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(total),
    },
  });
}
