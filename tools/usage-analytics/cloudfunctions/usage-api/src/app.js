'use strict';

const crypto = require('crypto');
const { URL } = require('url');
const {
  MAX_BODY_BYTES,
  REPORT_PATH,
  SUMMARY_PATH,
  normalizeInstallationId,
} = require('./validation');

const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '600',
});

const BASE_HEADERS = Object.freeze({
  ...CORS_HEADERS,
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
});

class HttpError extends Error {
  constructor(statusCode, code) {
    super(code);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function ignoreError() {}

function drainRequest(req) {
  req.on('error', ignoreError);
  req.resume();
}

function hashReadKey(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function createReadKeyMatcher(readKey) {
  if (typeof readKey !== 'string' || readKey.trim().length === 0) {
    return null;
  }

  // Compare equal-length digests so timingSafeEqual never throws on mismatched lengths.
  const expectedDigest = hashReadKey(readKey);
  return function matchesAuthorization(authorizationHeader) {
    if (typeof authorizationHeader !== 'string') {
      return false;
    }

    const match = /^Bearer ([^\s]+)$/i.exec(authorizationHeader);
    if (match === null) {
      return false;
    }

    const providedDigest = hashReadKey(match[1]);
    return crypto.timingSafeEqual(providedDigest, expectedDigest);
  };
}

function sendJson(res, statusCode, payload, extraHeaders) {
  if (res.headersSent) {
    if (!res.writableEnded) {
      res.end();
    }
    return;
  }

  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...BASE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function sendError(res, statusCode, code, extraHeaders) {
  sendJson(res, statusCode, { error: code }, extraHeaders);
}

function sendPreflight(res) {
  res.writeHead(204, {
    ...CORS_HEADERS,
    'Cache-Control': 'no-store',
  });
  res.end();
}

function isJsonContentType(header) {
  if (typeof header !== 'string') {
    return false;
  }

  const parts = header.split(';');
  if (parts[0].trim().toLowerCase() !== 'application/json') {
    return false;
  }

  for (let i = 1; i < parts.length; i += 1) {
    const parameter = parts[i].trim();
    if (parameter.length === 0) {
      return false;
    }

    const separator = parameter.indexOf('=');
    if (separator === -1) {
      return false;
    }

    const key = parameter.slice(0, separator).trim().toLowerCase();
    let value = parameter.slice(separator + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    value = value.toLowerCase();

    if (key === 'charset' && value !== 'utf-8' && value !== 'utf8') {
      return false;
    }
  }

  return true;
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    let declaredLength;

    if (contentLengthHeader !== undefined) {
      if (
        typeof contentLengthHeader !== 'string' ||
        !/^\d+$/.test(contentLengthHeader)
      ) {
        drainRequest(req);
        reject(new HttpError(400, 'invalid_content_length'));
        return;
      }

      declaredLength = Number(contentLengthHeader);
      if (!Number.isSafeInteger(declaredLength)) {
        drainRequest(req);
        reject(new HttpError(400, 'invalid_content_length'));
        return;
      }
      if (declaredLength > maxBytes) {
        drainRequest(req);
        reject(new HttpError(413, 'payload_too_large'));
        return;
      }
    }

    const chunks = [];
    let total = 0;
    let finished = false;

    function cleanup() {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('aborted', onAborted);
      // Keep the error listener attached so a late socket error cannot become uncaught.
    }

    function fail(error) {
      if (finished) {
        return;
      }
      finished = true;
      cleanup();
      reject(error);
    }

    function onData(chunk) {
      if (finished) {
        return;
      }

      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        fail(new HttpError(413, 'payload_too_large'));
        drainRequest(req);
        return;
      }
      chunks.push(buffer);
    }

    function onEnd() {
      if (finished) {
        return;
      }
      finished = true;
      cleanup();

      if (declaredLength !== undefined && total !== declaredLength) {
        reject(new HttpError(400, 'invalid_content_length'));
        return;
      }
      resolve(Buffer.concat(chunks, total));
    }

    function onError() {
      fail(new HttpError(400, 'request_error'));
    }

    function onAborted() {
      fail(new HttpError(400, 'request_aborted'));
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

function parseReportBody(raw) {
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    throw new HttpError(400, 'invalid_json');
  }

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_body');
  }

  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'installationId') {
    throw new HttpError(400, 'invalid_body');
  }

  const installationId = normalizeInstallationId(body.installationId);
  if (installationId === null) {
    throw new HttpError(400, 'invalid_installation_id');
  }
  return installationId;
}

async function handleReport(req, res, service) {
  if (!isJsonContentType(req.headers['content-type'])) {
    drainRequest(req);
    sendError(res, 415, 'unsupported_media_type');
    return;
  }

  const raw = await readBody(req, MAX_BODY_BYTES);
  const installationId = parseReportBody(raw);

  try {
    await service.report(installationId);
  } catch (error) {
    if (error && error.code === 'invalid_installation_id') {
      sendError(res, 400, 'invalid_installation_id');
      return;
    }
    throw error;
  }

  sendJson(res, 200, { ok: true });
}

async function routeRequest(req, res, service, matchesReadKey) {
  const method = req.method || '';

  if (method === 'OPTIONS') {
    drainRequest(req);
    sendPreflight(res);
    return;
  }

  let url;
  try {
    url = new URL(req.url || '/', 'http://127.0.0.1');
  } catch (error) {
    drainRequest(req);
    throw new HttpError(400, 'invalid_request_target');
  }

  const pathname = url.pathname;

  if (pathname !== REPORT_PATH && pathname !== SUMMARY_PATH) {
    drainRequest(req);
    sendError(res, 404, 'not_found');
    return;
  }

  if (pathname === REPORT_PATH) {
    if (method !== 'POST') {
      drainRequest(req);
      sendError(res, 405, 'method_not_allowed', { Allow: 'POST, OPTIONS' });
      return;
    }
    await handleReport(req, res, service);
    return;
  }

  if (method !== 'GET') {
    drainRequest(req);
    sendError(res, 405, 'method_not_allowed', { Allow: 'GET, OPTIONS' });
    return;
  }

  const authorized =
    matchesReadKey !== null &&
    matchesReadKey(req.headers.authorization);
  if (!authorized) {
    drainRequest(req);
    sendError(res, 401, 'unauthorized', { 'WWW-Authenticate': 'Bearer' });
    return;
  }

  const summary = await service.summary();
  sendJson(res, 200, summary);
}

function createRequestHandler({ service, readKey } = {}) {
  if (
    !service ||
    typeof service.report !== 'function' ||
    typeof service.summary !== 'function'
  ) {
    throw new TypeError('service must implement report and summary');
  }

  const matchesReadKey = createReadKeyMatcher(readKey);

  return async function handleRequest(req, res) {
    try {
      await routeRequest(req, res, service, matchesReadKey);
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }

      if (error instanceof HttpError) {
        sendError(res, error.statusCode, error.code);
        return;
      }

      sendError(res, 500, 'internal_error');
    }
  };
}

module.exports = { createRequestHandler };
