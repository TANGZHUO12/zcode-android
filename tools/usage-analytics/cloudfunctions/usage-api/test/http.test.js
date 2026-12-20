'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRequestHandler } = require('../src/app');
const { CosInstallationStore } = require('../src/cos-store');
const { UsageService } = require('../src/usage-service');
const {
  DAY_MS,
  INSTALLATION_KEY_PREFIX,
  MAX_BODY_BYTES,
  keyForInstallation,
} = require('../src/validation');
const { FakeCos } = require('./fake-cos');
const { closeServer, request, startServer } = require('./http-helpers');

const BUCKET = 'usage-test-1250000000';
const REGION = 'ap-guangzhou';
const T0 = Date.parse('2026-06-15T12:00:00.000Z');
const TEST_READ_KEY = 'test-usage-read-key-value';

function iso(ms) {
  return new Date(ms).toISOString();
}

function makeId(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function seedRecord(fake, id, firstSeenMs, lastSeenMs) {
  fake.seed(keyForInstallation(id), {
    firstSeen: iso(firstSeenMs),
    lastSeen: iso(lastSeenMs),
  });
}

function assertCors(res) {
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(
    res.headers['access-control-allow-methods'],
    'GET, POST, OPTIONS'
  );
  assert.equal(
    res.headers['access-control-allow-headers'],
    'Content-Type, Authorization'
  );
}

async function setup(t, options = {}) {
  const fake = new FakeCos(options.fakeOptions || {});
  if (options.seed) {
    options.seed(fake);
  }

  const store = new CosInstallationStore({
    cos: fake,
    bucket: BUCKET,
    region: REGION,
    pageSize: options.pageSize || 1000,
  });

  const ctx = {
    fake,
    store,
    now: options.now !== undefined ? options.now : T0,
  };
  const service = new UsageService({
    store,
    clock: () => ctx.now,
  });
  const readKey = 'readKey' in options ? options.readKey : TEST_READ_KEY;
  const handler = createRequestHandler({ service, readKey });
  const started = await startServer(handler);

  ctx.server = started.server;
  ctx.port = started.port;
  ctx.service = service;
  ctx.readKey = readKey;
  ctx.request = (requestOptions) => request(started.port, requestOptions);
  ctx.summary = (headers = {}) =>
    ctx.request({ path: '/v1/usage/summary', headers });
  ctx.authorizedSummary = () =>
    ctx.summary({ Authorization: `Bearer ${TEST_READ_KEY}` });
  ctx.report = (payload, headers = {}) => {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return ctx.request({
      method: 'POST',
      path: '/v1/usage/report',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body,
    });
  };

  t.after(() => closeServer(started.server));
  return ctx;
}

test('CORS preflight, method checks, path checks, and empty summary', async (t) => {
  const ctx = await setup(t);

  const preflight = await ctx.request({
    method: 'OPTIONS',
    path: '/v1/usage/report',
    headers: {
      Origin: 'https://example.test',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type, Authorization',
    },
  });
  assert.equal(preflight.status, 204);
  assertCors(preflight);
  assert.equal(preflight.headers['access-control-max-age'], '600');
  assert.equal(preflight.raw, '');

  const getReport = await ctx.request({ path: '/v1/usage/report' });
  assert.equal(getReport.status, 405);
  assert.deepEqual(getReport.json, { error: 'method_not_allowed' });
  assert.equal(getReport.headers.allow, 'POST, OPTIONS');
  assertCors(getReport);

  const postSummary = await ctx.request({
    method: 'POST',
    path: '/v1/usage/summary',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(postSummary.status, 405);
  assert.deepEqual(postSummary.json, { error: 'method_not_allowed' });
  assert.equal(postSummary.headers.allow, 'GET, OPTIONS');
  assertCors(postSummary);

  const putReport = await ctx.request({
    method: 'PUT',
    path: '/v1/usage/report',
  });
  assert.equal(putReport.status, 405);
  assertCors(putReport);

  for (const [method, path] of [
    ['GET', '/v1/usage/unknown'],
    ['POST', '/v1/usage/report/'],
    ['GET', '/v1/usage/report/'],
    ['POST', '/v2/usage/report'],
  ]) {
    const res = await ctx.request({
      method,
      path,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.deepEqual(res.json, { error: 'not_found' });
    assertCors(res);
  }

  const summary = await ctx.authorizedSummary();
  assert.equal(summary.status, 200);
  assert.deepEqual(summary.json, {
    total: 0,
    active1d: 0,
    active10d: 0,
    generatedAt: iso(T0),
  });
  assertCors(summary);
  assert.equal(summary.headers['cache-control'], 'no-store');
  assert.equal(summary.headers['x-content-type-options'], 'nosniff');
  assert.match(summary.headers['content-type'], /^application\/json/);
});

test('HTTP report and summary count each UUID once and never expose IDs', async (t) => {
  const ctx = await setup(t);
  const idA = makeId(1);
  const idB = makeId(2);

  let res = await ctx.report({ installationId: idA });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true });
  assertCors(res);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-type'], /^application\/json/);

  ctx.now = T0 + 1000;
  res = await ctx.report({ installationId: idA });
  assert.equal(res.status, 200);

  ctx.now = T0 + 2000;
  res = await ctx.report({ installationId: idA.toUpperCase() });
  assert.equal(res.status, 200);

  ctx.now = T0 + 3000;
  res = await ctx.report({ installationId: idB });
  assert.equal(res.status, 200);

  assert.deepEqual(ctx.fake.keys(INSTALLATION_KEY_PREFIX), [
    keyForInstallation(idA),
    keyForInstallation(idB),
  ]);
  assert.deepEqual(JSON.parse(ctx.fake.getText(keyForInstallation(idA))), {
    firstSeen: iso(T0),
    lastSeen: iso(T0 + 2000),
  });
  assert.deepEqual(JSON.parse(ctx.fake.getText(keyForInstallation(idB))), {
    firstSeen: iso(T0 + 3000),
    lastSeen: iso(T0 + 3000),
  });

  const summary = await ctx.authorizedSummary();
  assert.equal(summary.status, 200);
  assert.deepEqual(summary.json, {
    total: 2,
    active1d: 2,
    active10d: 2,
    generatedAt: iso(T0 + 3000),
  });
  assertCors(summary);
  assert.deepEqual(Object.keys(summary.json).sort(), [
    'active10d',
    'active1d',
    'generatedAt',
    'total',
  ]);

  const serialized = summary.raw.toLowerCase();
  assert.equal(serialized.includes(idA), false);
  assert.equal(serialized.includes(idB), false);
  assert.equal(summary.raw.includes('firstSeen'), false);
  assert.equal(summary.raw.includes('lastSeen'), false);
});

test('summary requires Bearer read key and 401 responses leak nothing', async (t) => {
  const ctx = await setup(t);
  const id = makeId(60);
  seedRecord(ctx.fake, id, T0 - 1000, T0 - 1000);

  const missing = await ctx.summary();
  assert.equal(missing.status, 401);
  assert.equal(missing.raw, '{"error":"unauthorized"}');
  assert.deepEqual(missing.json, { error: 'unauthorized' });
  assertCors(missing);
  assert.equal(missing.headers['www-authenticate'], 'Bearer');
  assert.equal(missing.headers['cache-control'], 'no-store');
  assert.equal(ctx.fake.listCalls.length, 0);
  assert.equal(ctx.fake.getCalls.length, 0);

  const wrongHeaders = [
    { Authorization: 'Bearer wrong-key' },
    { Authorization: 'Bearer ' },
    { Authorization: `Bearer ${TEST_READ_KEY}x` },
    { Authorization: `Bearer ${TEST_READ_KEY.slice(0, -1)}` },
    { Authorization: `Bearer  ${TEST_READ_KEY}` },
    { Authorization: `Bearer ${TEST_READ_KEY} extra` },
    { Authorization: TEST_READ_KEY },
    { Authorization: `Basic ${TEST_READ_KEY}` },
  ];
  for (const headers of wrongHeaders) {
    const res = await ctx.summary(headers);
    assert.equal(res.status, 401, JSON.stringify(headers));
    assert.equal(res.raw, '{"error":"unauthorized"}');
    assert.deepEqual(res.json, { error: 'unauthorized' });
    assertCors(res);
    assert.equal(res.headers['www-authenticate'], 'Bearer');
    assert.equal(res.raw.includes(TEST_READ_KEY), false);
    assert.equal(res.raw.includes(id), false);
    assert.equal(res.raw.includes('total'), false);
    assert.equal(res.raw.includes('active'), false);
    assert.equal(res.raw.includes('generatedAt'), false);
    assert.equal(ctx.fake.listCalls.length, 0);
  }

  const ok = await ctx.summary({ Authorization: `Bearer ${TEST_READ_KEY}` });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, {
    total: 1,
    active1d: 1,
    active10d: 1,
    generatedAt: iso(T0),
  });
  assertCors(ok);
  assert.equal(ok.raw.includes(id), false);
  assert.equal(ok.raw.includes(TEST_READ_KEY), false);
  assert.equal(ctx.fake.listCalls.length, 1);

  const lowerScheme = await ctx.summary({
    Authorization: `bearer ${TEST_READ_KEY}`,
  });
  assert.equal(lowerScheme.status, 200);
  assert.equal(lowerScheme.raw.includes(id), false);
  assert.equal(ctx.fake.listCalls.length, 2);

  const wrongAfter = await ctx.summary({ Authorization: 'Bearer wrong-key' });
  assert.equal(wrongAfter.status, 401);
  assert.equal(wrongAfter.raw, '{"error":"unauthorized"}');
  assert.equal(ctx.fake.listCalls.length, 2);
});

test('summary fails closed when USAGE_READ_KEY is not configured', async (t) => {
  const missingKeys = [null, '', '   ', undefined, 123];

  for (const configuredKey of missingKeys) {
    const ctx = await setup(t, { readKey: configuredKey });
    const id = makeId(70);
    seedRecord(ctx.fake, id, T0 - 1000, T0 - 1000);

    const attempts = [
      {},
      { Authorization: 'Bearer anything' },
      { Authorization: `Bearer ${String(configuredKey)}` },
    ];
    for (const headers of attempts) {
      const res = await ctx.summary(headers);
      assert.equal(res.status, 401, String(configuredKey));
      assert.equal(res.raw, '{"error":"unauthorized"}');
      assertCors(res);
      assert.equal(res.raw.includes(id), false);
      assert.equal(res.raw.includes('total'), false);
      assert.equal(res.raw.includes('active'), false);
      assert.equal(ctx.fake.listCalls.length, 0);
      assert.equal(ctx.fake.getCalls.length, 0);
    }
  }
});

test('report remains public, accepts only installationId, and returns only ok', async (t) => {
  const ctx = await setup(t);
  const id = makeId(80);

  let res = await ctx.report({ installationId: id });
  assert.equal(res.status, 200);
  assert.equal(res.raw, '{"ok":true}');
  assert.deepEqual(res.json, { ok: true });
  assertCors(res);
  assert.equal(res.raw.includes('total'), false);
  assert.equal(res.raw.includes('active'), false);
  assert.equal(res.raw.includes(id), false);
  assert.equal(ctx.fake.listCalls.length, 0);

  res = await ctx.report({ installationId: id }, { Authorization: 'Bearer wrong-key' });
  assert.equal(res.status, 200);
  assert.equal(res.raw, '{"ok":true}');

  res = await ctx.report({ installationId: id, chat: 'x' });
  assert.equal(res.status, 400);
  assert.deepEqual(res.json, { error: 'invalid_body' });
  assert.equal(ctx.fake.listCalls.length, 0);
  assert.equal(ctx.fake.putCalls.length, 2);
});

test('report rejects malformed JSON, unknown fields, invalid UUIDs, and bad content types', async (t) => {
  const ctx = await setup(t);
  const id = makeId(10);

  let res = await ctx.report('{"installationId":');
  assert.equal(res.status, 400);
  assert.deepEqual(res.json, { error: 'invalid_json' });
  assertCors(res);

  res = await ctx.report('');
  assert.equal(res.status, 400);
  assert.deepEqual(res.json, { error: 'invalid_json' });

  const invalidBodies = [
    '[]',
    'null',
    '"text"',
    '123',
    '{}',
    JSON.stringify({ deviceModel: 'Pixel' }),
    JSON.stringify({ installationId: id, deviceModel: 'Pixel' }),
    JSON.stringify({ installationId: id, ip: '127.0.0.1' }),
  ];
  for (const raw of invalidBodies) {
    res = await ctx.report(raw);
    assert.equal(res.status, 400, raw);
    assert.deepEqual(res.json, { error: 'invalid_body' }, raw);
  }

  const invalidIds = [
    'not-a-uuid',
    `${id}x`,
    id.slice(0, -1),
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-4000-0000-000000000000',
    `../${id}`,
    '',
    123,
    null,
    true,
    {},
    [],
  ];
  for (const value of invalidIds) {
    res = await ctx.report({ installationId: value });
    assert.equal(res.status, 400, JSON.stringify(value));
    assert.deepEqual(
      res.json,
      { error: 'invalid_installation_id' },
      JSON.stringify(value)
    );
  }

  res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ installationId: id }),
  });
  assert.equal(res.status, 415);
  assert.deepEqual(res.json, { error: 'unsupported_media_type' });
  assertCors(res);

  res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    body: JSON.stringify({ installationId: id }),
  });
  assert.equal(res.status, 415);

  res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    headers: { 'Content-Type': 'application/json; charset=latin1' },
    body: JSON.stringify({ installationId: id }),
  });
  assert.equal(res.status, 415);

  assert.equal(ctx.fake.keys(INSTALLATION_KEY_PREFIX).length, 0);

  res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ installationId: id }),
  });
  assert.equal(res.status, 200);

  res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    headers: { 'Content-Type': 'application/json; charset="utf-8"' },
    body: JSON.stringify({ installationId: id }),
  });
  assert.equal(res.status, 200);
  assert.equal(ctx.fake.keys(INSTALLATION_KEY_PREFIX).length, 1);
});

test('report enforces the 1024-byte body limit for content-length and chunked requests', async (t) => {
  const ctx = await setup(t);

  const exactId = makeId(20);
  const exactBase = JSON.stringify({ installationId: exactId });
  const exactBody =
    exactBase + ' '.repeat(MAX_BODY_BYTES - Buffer.byteLength(exactBase));
  assert.equal(Buffer.byteLength(exactBody), MAX_BODY_BYTES);

  let res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(exactBody)),
    },
    body: exactBody,
  });
  assert.equal(res.status, 200);
  assert.ok(ctx.fake.getText(keyForInstallation(exactId)));

  const overId = makeId(21);
  const overBase = JSON.stringify({ installationId: overId });
  const overBody =
    overBase + ' '.repeat(MAX_BODY_BYTES + 1 - Buffer.byteLength(overBase));
  assert.equal(Buffer.byteLength(overBody), MAX_BODY_BYTES + 1);

  res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(overBody)),
    },
    body: overBody,
  });
  assert.equal(res.status, 413);
  assert.deepEqual(res.json, { error: 'payload_too_large' });
  assertCors(res);

  res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    headers: {
      'Content-Type': 'application/json',
      'Transfer-Encoding': 'chunked',
    },
    body: overBody,
  });
  assert.equal(res.status, 413);
  assert.deepEqual(res.json, { error: 'payload_too_large' });
  assertCors(res);

  const chunkedExactId = makeId(22);
  const chunkedExactBase = JSON.stringify({
    installationId: chunkedExactId,
  });
  const chunkedExactBody =
    chunkedExactBase +
    ' '.repeat(MAX_BODY_BYTES - Buffer.byteLength(chunkedExactBase));
  res = await ctx.request({
    method: 'POST',
    path: '/v1/usage/report',
    headers: {
      'Content-Type': 'application/json',
      'Transfer-Encoding': 'chunked',
    },
    body: chunkedExactBody,
  });
  assert.equal(res.status, 200);
  assert.ok(ctx.fake.getText(keyForInstallation(chunkedExactId)));

  assert.equal(ctx.fake.getText(keyForInstallation(overId)), undefined);
  assert.deepEqual(ctx.fake.keys(INSTALLATION_KEY_PREFIX), [
    keyForInstallation(exactId),
    keyForInstallation(chunkedExactId),
  ]);
});

test('summary paginates COS, skips bad records, and returns aggregate-only JSON', async (t) => {
  const now = T0;
  const activeIds = [
    makeId(31),
    makeId(32),
    makeId(33),
    makeId(34),
    makeId(35),
  ];
  const ages = [0, 2 * DAY_MS, 5 * DAY_MS, 12 * DAY_MS, 30 * DAY_MS];

  const ctx = await setup(t, {
    pageSize: 2,
    seed(fake) {
      for (let i = 0; i < ages.length; i += 1) {
        seedRecord(
          fake,
          activeIds[i],
          now - ages[i] - DAY_MS,
          now - ages[i]
        );
      }
      fake.seed(keyForInstallation(makeId(41)), '{bad-record');
      fake.seed(`${INSTALLATION_KEY_PREFIX}zzz-stray.txt`, 'ignored');
      fake.seed(`other/${makeId(31)}.json`, {
        firstSeen: iso(now),
        lastSeen: iso(now),
      });
    },
  });

  const res = await ctx.authorizedSummary();
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, {
    total: 5,
    active1d: 1,
    active10d: 3,
    generatedAt: iso(now),
  });
  assertCors(res);

  assert.equal(ctx.fake.listCalls.length, 4);
  for (const call of ctx.fake.listCalls) {
    assert.equal(call.Bucket, BUCKET);
    assert.equal(call.Region, REGION);
    assert.equal(call.Prefix, INSTALLATION_KEY_PREFIX);
    assert.equal(call.MaxKeys, 2);
  }
  assert.equal(ctx.fake.listCalls[0].Marker, undefined);
  for (let i = 1; i < ctx.fake.listCalls.length; i += 1) {
    assert.equal(typeof ctx.fake.listCalls[i].Marker, 'string');
    assert.ok(ctx.fake.listCalls[i].Marker.length > 0);
  }

  const serialized = res.raw.toLowerCase();
  for (const id of activeIds) {
    assert.equal(serialized.includes(id), false, `summary leaked ${id}`);
  }
  assert.equal(serialized.includes('firstseen'), false);
  assert.equal(serialized.includes('lastseen'), false);
  assert.deepEqual(Object.keys(res.json).sort(), [
    'active10d',
    'active1d',
    'generatedAt',
    'total',
  ]);
});

test('unexpected COS errors become generic 500 JSON responses with CORS', async (t) => {
  const ctx = await setup(t);
  const id = makeId(50);

  ctx.fake.failPut = true;
  let res = await ctx.report({ installationId: id });
  assert.equal(res.status, 500);
  assert.deepEqual(res.json, { error: 'internal_error' });
  assertCors(res);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.raw.includes('simulated'), false);

  ctx.fake.failPut = false;
  res = await ctx.report({ installationId: id });
  assert.equal(res.status, 200);

  ctx.fake.failList = true;
  res = await ctx.authorizedSummary();
  assert.equal(res.status, 500);
  assert.deepEqual(res.json, { error: 'internal_error' });
  assertCors(res);
  assert.equal(res.raw.includes('simulated'), false);
});
