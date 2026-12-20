'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { CosInstallationStore } = require('../src/cos-store');
const { UsageService } = require('../src/usage-service');
const {
  DAY_MS,
  INSTALLATION_KEY_PREFIX,
  keyForInstallation,
} = require('../src/validation');
const { FakeCos } = require('./fake-cos');

const BUCKET = 'usage-test-1250000000';
const REGION = 'ap-guangzhou';
const T0 = Date.parse('2026-06-15T12:00:00.000Z');

function iso(ms) {
  return new Date(ms).toISOString();
}

function makeId(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function makeStore(fake, pageSize = 1000) {
  return new CosInstallationStore({
    cos: fake,
    bucket: BUCKET,
    region: REGION,
    pageSize,
  });
}

function seedRecord(fake, id, firstSeenMs, lastSeenMs) {
  fake.seed(keyForInstallation(id), {
    firstSeen: iso(firstSeenMs),
    lastSeen: iso(lastSeenMs),
  });
}

test('first report creates only the installation object with server timestamps', async () => {
  const fake = new FakeCos();
  const service = new UsageService({
    store: makeStore(fake),
    clock: () => T0,
  });
  const id = makeId(1);

  const record = await service.report(id);
  assert.deepEqual(record, { firstSeen: iso(T0), lastSeen: iso(T0) });

  const raw = fake.getText(keyForInstallation(id));
  assert.deepEqual(Object.keys(JSON.parse(raw)), ['firstSeen', 'lastSeen']);
  assert.deepEqual(JSON.parse(raw), record);
  assert.equal(fake.putCalls.length, 1);
  assert.equal(fake.putCalls[0].Key, keyForInstallation(id));
  assert.equal(fake.keys(INSTALLATION_KEY_PREFIX).length, 1);
});

test('repeated reports for the same UUID update lastSeen without increasing total', async () => {
  const fake = new FakeCos();
  let now = T0;
  const service = new UsageService({
    store: makeStore(fake),
    clock: () => now,
  });
  const id = makeId(2);

  await service.report(id);
  now = T0 + 60 * 1000;
  await service.report(id);
  now = T0 + 120 * 1000;
  await service.report(id.toUpperCase());

  const stored = JSON.parse(fake.getText(keyForInstallation(id)));
  assert.deepEqual(stored, {
    firstSeen: iso(T0),
    lastSeen: iso(T0 + 120 * 1000),
  });
  assert.equal(fake.keys(INSTALLATION_KEY_PREFIX).length, 1);
  assert.equal(fake.putCalls.length, 3);

  const summary = await service.summary();
  assert.equal(summary.total, 1);
  assert.equal(summary.active1d, 1);
  assert.equal(summary.active10d, 1);
});

test('concurrent reports for the same UUID stay single-key and lastSeen is monotonic', async () => {
  const fake = new FakeCos({ delayMs: 1 });
  let tick = 0;
  const service = new UsageService({
    store: makeStore(fake),
    clock: () => {
      const value = T0 + tick * 1000;
      tick += 1;
      return value;
    },
  });
  const id = makeId(3);

  const pending = [];
  for (let i = 0; i < 5; i += 1) {
    pending.push(service.report(id));
  }
  const results = await Promise.all(pending);

  assert.equal(results.length, 5);
  assert.deepEqual(fake.keys(INSTALLATION_KEY_PREFIX), [keyForInstallation(id)]);
  assert.equal(fake.putCalls.length, 5);
  assert.deepEqual(
    Array.from(new Set(fake.putCalls.map((call) => call.Key))),
    [keyForInstallation(id)]
  );

  const bodies = fake.putCalls.map((call) => JSON.parse(call.Body));
  for (const body of bodies) {
    assert.equal(body.firstSeen, iso(T0));
  }
  const lastSeenValues = bodies.map((body) => Date.parse(body.lastSeen));
  for (let i = 1; i < lastSeenValues.length; i += 1) {
    assert.ok(
      lastSeenValues[i] >= lastSeenValues[i - 1],
      `lastSeen regressed: ${bodies[i - 1].lastSeen} -> ${bodies[i].lastSeen}`
    );
  }
  assert.equal(lastSeenValues[lastSeenValues.length - 1], T0 + 4000);
  assert.deepEqual(JSON.parse(fake.getText(keyForInstallation(id))), {
    firstSeen: iso(T0),
    lastSeen: iso(T0 + 4000),
  });

  const summary = await service.summary();
  assert.equal(summary.total, 1);
  assert.equal(summary.active1d, 1);
  assert.equal(summary.active10d, 1);
});

test('lastSeen never moves backwards when the server clock is earlier than stored lastSeen', async () => {
  const fake = new FakeCos();
  const id = makeId(4);
  seedRecord(fake, id, T0, T0 + 10 * DAY_MS);

  let now = T0 + 5 * DAY_MS;
  const service = new UsageService({
    store: makeStore(fake),
    clock: () => now,
  });

  let record = await service.report(id);
  assert.deepEqual(record, {
    firstSeen: iso(T0),
    lastSeen: iso(T0 + 10 * DAY_MS),
  });

  now = T0 + 11 * DAY_MS;
  record = await service.report(id);
  assert.deepEqual(record, {
    firstSeen: iso(T0),
    lastSeen: iso(T0 + 11 * DAY_MS),
  });
});

test('malformed existing records are replaced and counted once after repair', async () => {
  const fake = new FakeCos();
  const id = makeId(5);
  const key = keyForInstallation(id);
  fake.seed(key, '{broken json');

  const service = new UsageService({
    store: makeStore(fake),
    clock: () => T0,
  });

  const record = await service.report(id);
  assert.deepEqual(record, { firstSeen: iso(T0), lastSeen: iso(T0) });
  assert.deepEqual(JSON.parse(fake.getText(key)), record);

  const summary = await service.summary();
  assert.deepEqual(summary, {
    total: 1,
    active1d: 1,
    active10d: 1,
    generatedAt: iso(T0),
  });
});

test('summary applies inclusive 1-day and 10-day boundaries', async () => {
  const fake = new FakeCos();
  const now = T0;
  const ids = {
    active1dExact: makeId(11),
    active1dMinus1ms: makeId(12),
    active10dExact: makeId(13),
    active10dMinus1ms: makeId(14),
    recent: makeId(15),
  };

  seedRecord(fake, ids.active1dExact, now - 20 * DAY_MS, now - DAY_MS);
  seedRecord(fake, ids.active1dMinus1ms, now - 20 * DAY_MS, now - DAY_MS - 1);
  seedRecord(fake, ids.active10dExact, now - 11 * DAY_MS, now - 10 * DAY_MS);
  seedRecord(
    fake,
    ids.active10dMinus1ms,
    now - 11 * DAY_MS,
    now - 10 * DAY_MS - 1
  );
  seedRecord(fake, ids.recent, now - DAY_MS, now);

  const service = new UsageService({
    store: makeStore(fake),
    clock: () => now,
  });
  const summary = await service.summary();

  assert.deepEqual(summary, {
    total: 5,
    active1d: 2,
    active10d: 4,
    generatedAt: iso(now),
  });
  assert.deepEqual(Object.keys(summary).sort(), [
    'active10d',
    'active1d',
    'generatedAt',
    'total',
  ]);

  const serialized = JSON.stringify(summary).toLowerCase();
  for (const id of Object.values(ids)) {
    assert.equal(serialized.includes(id), false, `summary leaked ${id}`);
  }
});

test('summary skips malformed records, stray keys, and folder placeholders', async () => {
  const fake = new FakeCos();
  const now = T0;
  const validId = makeId(21);
  seedRecord(fake, validId, now - 2 * DAY_MS, now - 1000);

  fake.seed(keyForInstallation(makeId(22)), '{not-json');
  fake.seed(keyForInstallation(makeId(23)), JSON.stringify({ firstSeen: iso(now) }));
  fake.seed(
    keyForInstallation(makeId(24)),
    JSON.stringify({ firstSeen: iso(now), lastSeen: '2026-06-15' })
  );
  fake.seed(
    keyForInstallation(makeId(25)),
    JSON.stringify({ firstSeen: iso(now), lastSeen: iso(now - 1) })
  );
  fake.seed(`${INSTALLATION_KEY_PREFIX}not-a-uuid.json`, {
    firstSeen: iso(now),
    lastSeen: iso(now),
  });
  fake.seed(INSTALLATION_KEY_PREFIX, 'folder placeholder');
  fake.seed(`other/${makeId(21)}.json`, {
    firstSeen: iso(now),
    lastSeen: iso(now),
  });

  const service = new UsageService({
    store: makeStore(fake),
    clock: () => now,
  });
  const summary = await service.summary();

  assert.deepEqual(summary, {
    total: 1,
    active1d: 1,
    active10d: 1,
    generatedAt: iso(now),
  });

  const fetchedKeys = fake.getCalls.map((call) => call.Key);
  assert.equal(fetchedKeys.includes(INSTALLATION_KEY_PREFIX), false);
  assert.equal(
    fetchedKeys.includes(`${INSTALLATION_KEY_PREFIX}not-a-uuid.json`),
    false
  );
  assert.equal(fetchedKeys.includes(`other/${makeId(21)}.json`), false);
  assert.equal(fetchedKeys.length, 5);
});

test('summary follows COS listing pagination and returns only aggregate fields', async () => {
  const fake = new FakeCos();
  const now = T0;
  const activeIds = [];
  const ages = [0, 2 * DAY_MS, 5 * DAY_MS, 12 * DAY_MS, 30 * DAY_MS];

  for (let i = 0; i < ages.length; i += 1) {
    const id = makeId(30 + i);
    activeIds.push(id);
    seedRecord(fake, id, now - ages[i] - DAY_MS, now - ages[i]);
  }
  fake.seed(keyForInstallation(makeId(40)), '{bad');
  fake.seed(`${INSTALLATION_KEY_PREFIX}zzz-stray.txt`, 'ignored');

  const service = new UsageService({
    store: makeStore(fake, 2),
    clock: () => now,
  });
  const summary = await service.summary();

  assert.deepEqual(summary, {
    total: 5,
    active1d: 1,
    active10d: 3,
    generatedAt: iso(now),
  });
  assert.equal(fake.listCalls.length, 4);
  for (const call of fake.listCalls) {
    assert.equal(call.MaxKeys, 2);
  }
  assert.equal(fake.listCalls[0].Marker, undefined);
  for (let i = 1; i < fake.listCalls.length; i += 1) {
    assert.equal(typeof fake.listCalls[i].Marker, 'string');
    assert.notEqual(fake.listCalls[i].Marker, '');
  }

  const serialized = JSON.stringify(summary).toLowerCase();
  for (const id of activeIds) {
    assert.equal(serialized.includes(id), false);
  }
  assert.equal(serialized.includes('firstseen'), false);
  assert.equal(serialized.includes('lastseen'), false);
});

test('report releases its keyed lock after a COS write failure', async () => {
  const fake = new FakeCos();
  const id = makeId(51);
  const service = new UsageService({
    store: makeStore(fake),
    clock: () => T0,
  });

  fake.failPut = true;
  await assert.rejects(() => service.report(id), /simulated put failure/);
  assert.equal(service.mutex.size, 0);

  fake.failPut = false;
  const record = await service.report(id);
  assert.deepEqual(record, { firstSeen: iso(T0), lastSeen: iso(T0) });
  assert.equal(service.mutex.size, 0);
});

test('summary and report propagate unexpected COS errors', async () => {
  const fakeList = new FakeCos();
  seedRecord(fakeList, makeId(61), T0, T0);
  fakeList.failList = true;
  const listService = new UsageService({
    store: makeStore(fakeList),
    clock: () => T0,
  });
  await assert.rejects(() => listService.summary(), /simulated list failure/);

  const fakeGet = new FakeCos();
  seedRecord(fakeGet, makeId(62), T0, T0);
  fakeGet.failGet = true;
  const getService = new UsageService({
    store: makeStore(fakeGet),
    clock: () => T0,
  });
  await assert.rejects(() => getService.summary(), /simulated get failure/);
});

test('report rejects an invalid installationId at the service boundary', async () => {
  const fake = new FakeCos();
  const service = new UsageService({
    store: makeStore(fake),
    clock: () => T0,
  });

  await assert.rejects(
    () => service.report('not-a-uuid'),
    (error) => error.code === 'invalid_installation_id'
  );
  assert.equal(fake.getCalls.length, 0);
  assert.equal(fake.putCalls.length, 0);
});
