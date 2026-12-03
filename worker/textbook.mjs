const BOOK_KEY = 'textbook.pdf';
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const CACHE_CONTROL = 'no-store';
const PDF_PREFIX = [37, 80, 68, 70, 45]; // %PDF-

function errorResponse(error, status, headers = {}) {
  return Response.json({ error }, {
    status,
    headers: { 'Cache-Control': CACHE_CONTROL, ...headers },
  });
}

// A single HTTP byte range with inclusive endpoints.
function parseRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const count = Number(match[2]);
    if (!Number.isSafeInteger(count) || count === 0) return null;
    return { first: Math.max(0, size - count), last: size - 1 };
  }
  const first = Number(match[1]);
  const last = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first >= size || last < first) return null;
  return { first, last: Math.min(last, size - 1) };
}

export async function serveTextbook(request, env) {
  const head = request.method === 'HEAD';
  if (request.method !== 'GET' && !head) {
    return errorResponse('method_not_allowed', 405, { Allow: 'GET, HEAD' });
  }

  const fail = (error, status, headers) => {
    const response = errorResponse(error, status, headers);
    return head ? new Response(null, { status, headers: response.headers }) : response;
  };
  const bucket = env?.BOOKS;
  if (!bucket) return fail('textbook_unavailable', 404);

  const rangeValue = head ? null : request.headers.get('Range');
  let size;
  let range;
  if (head || rangeValue !== null) {
    size = (await bucket.head(BOOK_KEY))?.size;
    if (!Number.isSafeInteger(size) || size < PDF_PREFIX.length) return fail('textbook_unavailable', 404);
    if (rangeValue !== null) {
      range = parseRange(rangeValue, size);
      if (!range) return fail('invalid_byte_range', 416, {
        'Content-Range': `bytes */${size}`,
        'Accept-Ranges': 'bytes',
      });
    }
  }

  let length = range ? range.last - range.first + 1 : size;
  let body = null;
  if (!head) {
    const options = range ? { range: { offset: range.first, length } } : undefined;
    const object = await bucket.get(BOOK_KEY, options);
    if (!object?.body || !Number.isSafeInteger(object.size) || object.size < PDF_PREFIX.length ||
        (range && object.size !== size)) {
      await object?.body?.cancel();
      return fail('textbook_unavailable', 404);
    }
    size = object.size;
    length ??= size;
    body = object.body;
    // Workers get Content-Length from the known length of the response body.
    if (typeof FixedLengthStream === 'function') {
      body = body.pipeThrough(new FixedLengthStream(length));
    }
  }

  const headers = {
    'Content-Type': 'application/pdf',
    'Content-Length': String(length),
    'Content-Disposition': 'inline; filename="textbook.pdf"',
    'Cache-Control': CACHE_CONTROL,
    'Accept-Ranges': 'bytes',
  };
  if (range) headers['Content-Range'] = `bytes ${range.first}-${range.last}/${size}`;
  return new Response(body, { status: range ? 206 : 200, headers });
}

function sameToken(expected, supplied) {
  let mismatch = 0;
  for (let i = 0; i < 64; i++) mismatch |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return mismatch === 0;
}

async function verifyPdfPrefix(body) {
  if (!body) return null;
  const reader = body.getReader();
  const buffered = [];
  let prefixOffset = 0;
  try {
    while (prefixOffset < PDF_PREFIX.length) {
      const { value, done } = await reader.read();
      if (done) {
        reader.releaseLock();
        return null;
      }
      if (!value.byteLength) continue;
      const checkLength = Math.min(value.length, PDF_PREFIX.length - prefixOffset);
      for (let i = 0; i < checkLength; i++) {
        if (value[i] !== PDF_PREFIX[prefixOffset + i]) {
          await reader.cancel();
          reader.releaseLock();
          return null;
        }
      }
      prefixOffset += checkLength;
      buffered.push(value);
    }
  } catch (error) {
    reader.releaseLock();
    throw error;
  }

  return new ReadableStream({
    async pull(controller) {
      if (buffered.length) {
        controller.enqueue(buffered.shift());
        return;
      }
      let next;
      try { next = await reader.read(); }
      catch (error) {
        reader.releaseLock();
        throw error;
      }
      if (next.done) {
        reader.releaseLock();
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
    async cancel(reason) {
      try { await reader.cancel(reason); }
      finally { reader.releaseLock(); }
    },
  });
}

export async function uploadTextbook(request, env) {
  const token = env?.TEXTBOOK_UPLOAD_TOKEN;
  const bucket = env?.BOOKS;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || !bucket) {
    return errorResponse('not_found', 404);
  }
  if (request.method !== 'PUT') return errorResponse('method_not_allowed', 405, { Allow: 'PUT' });
  const supplied = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '')?.[1];
  if (!supplied || !sameToken(token, supplied)) return errorResponse('authentication_required', 401);

  const lengthHeader = request.headers.get('Content-Length');
  if (lengthHeader === null) return errorResponse('content_length_required', 411);
  const length = Number(lengthHeader);
  if (!/^\d+$/.test(lengthHeader) || length < PDF_PREFIX.length) return errorResponse('invalid_content_length', 400);
  if (!Number.isSafeInteger(length) || length > MAX_UPLOAD_BYTES) return errorResponse('textbook_too_large', 413);
  const checksum = request.headers.get('X-Content-SHA256');
  if (checksum !== null && !/^[a-f0-9]{64}$/i.test(checksum)) return errorResponse('invalid_checksum', 400);
  if (await bucket.head(BOOK_KEY)) return errorResponse('textbook_already_uploaded', 409);
  if (typeof FixedLengthStream !== 'function') return errorResponse('textbook_upload_unavailable', 503);

  const pdf = await verifyPdfPrefix(request.body);
  if (!pdf) return errorResponse('invalid_pdf_header', 415);
  const body = pdf.pipeThrough(new FixedLengthStream(length));
  let stored;
  try {
    stored = await bucket.put(BOOK_KEY, body, {
      onlyIf: new Headers({ 'If-None-Match': '*' }),
      httpMetadata: { contentType: 'application/pdf', cacheControl: CACHE_CONTROL },
      ...(checksum ? { sha256: checksum.toLowerCase() } : {}),
    });
  } finally {
    if (!body.locked) await body.cancel().catch(() => {});
  }
  if (!stored) return errorResponse('textbook_already_uploaded', 409);
  return Response.json({ stored: true, size: stored.size }, {
    status: 201,
    headers: { 'Cache-Control': CACHE_CONTROL },
  });
}
