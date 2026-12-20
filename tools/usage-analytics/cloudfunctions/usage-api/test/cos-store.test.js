'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  CosInstallationStore,
  DEFAULT_PAGE_SIZE,
} = require('../src/cos-store');
const { INSTALLATION_KEY_PREFIX, keyForInstallation } = require('../src/validation');
const { FakeCos } = require('./fake-cos');

const UUID_A = '550e8400-e29b-41d4-a716-446655440000';
const BUCKET = 'usage-test-1250000000';
const REGION = 'ap-guangzhou';

function makeStore(cos, options = {}) {
  return new CosInstallationStore({
    cos,
    bucket: BUCKET,
    region: REGION,
    ...options,
  });
}

test('getText reads buffer and string bodies and maps only missing objects to null', async () => {
  const key = keyForInstallation(UUID_A);
  const fake = new FakeCos();
  fake.seed(key, '{"firstSeen":"a","lastSeen":"b"}');

  const store = makeStore(fake);
  assert.equal(await store.getText(key), '{"firstSeen":"a","lastSeen":"b"}');
  assert.equal(await store.getText(keyForInstallation('123e4567-e89b-42d3-a456-426614174000')), null);
  assert.equal(fake.getCalls[0].Bucket, BUCKET);
  assert.equal(fake.getCalls[0].Region, REGION);

  const stringBodyFake = new FakeCos({ bodyAsString: true });
  stringBodyFake.seed(key, 'hello');
  assert.equal(await makeStore(stringBodyFake).getText(key), 'hello');
});

test('getText treats a NoSuchBucket 404 as an error, not a missing record', async () => {
  const cos = {
    getObject(params, callback) {
      callback(Object.assign(new Error('bucket missing'), {
        code: 'NoSuchBucket',
        statusCode: 404,
      }));
    },
    putObject() {},
    getBucket() {},
  };
  const store = makeStore(cos);
  await assert.rejects(() => store.getText(keyForInstallation(UUID_A)), /bucket missing/);
});

test('putText writes JSON metadata and body to the requested COS key', async () => {
  const fake = new FakeCos();
  const store = makeStore(fake);
  const key = keyForInstallation(UUID_A);
  const text = JSON.stringify({
    firstSeen: '2026-06-15T12:00:00.000Z',
    lastSeen: '2026-06-15T12:00:00.000Z',
  });

  await store.putText(key, text);
  assert.equal(fake.putCalls.length, 1);
  assert.deepEqual(fake.putCalls[0], {
    Bucket: BUCKET,
    Region: REGION,
    Key: key,
    Body: text,
    ContentType: 'application/json; charset=utf-8',
    CacheControl: 'no-store',
  });
  assert.equal(fake.getText(key), text);
});

test('listKeys paginates the installation prefix using markers', async () => {
  const fake = new FakeCos();
  const ids = [
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000004',
    '00000000-0000-4000-8000-000000000005',
  ];
  const keys = ids.map(keyForInstallation);
  for (const key of keys) {
    fake.seed(key, '{}');
  }
  fake.seed('other/object.json', '{}');

  const store = makeStore(fake, { pageSize: 2 });
  const listed = await store.listKeys();

  assert.deepEqual(listed, keys);
  assert.equal(fake.listCalls.length, 3);
  assert.deepEqual(
    fake.listCalls.map((call) => call.Marker),
    [undefined, keys[1], keys[3]]
  );
  for (const call of fake.listCalls) {
    assert.equal(call.Bucket, BUCKET);
    assert.equal(call.Region, REGION);
    assert.equal(call.Prefix, INSTALLATION_KEY_PREFIX);
    assert.equal(call.MaxKeys, 2);
  }
});

test('listKeys falls back to the last key when NextMarker is absent', async () => {
  const fake = new FakeCos({ omitNextMarker: true });
  const ids = [
    '00000000-0000-4000-8000-000000000011',
    '00000000-0000-4000-8000-000000000012',
    '00000000-0000-4000-8000-000000000013',
  ];
  const keys = ids.map(keyForInstallation);
  for (const key of keys) {
    fake.seed(key, '{}');
  }

  const listed = await makeStore(fake, { pageSize: 1 }).listKeys();
  assert.deepEqual(listed, keys);
  assert.equal(fake.listCalls.length, 3);
  assert.deepEqual(
    fake.listCalls.map((call) => call.Marker),
    [undefined, keys[0], keys[1]]
  );
});

test('listKeys handles string IsTruncated values and empty buckets', async () => {
  const fake = new FakeCos({ stringTruncated: true });
  const keys = [
    keyForInstallation('00000000-0000-4000-8000-000000000021'),
    keyForInstallation('00000000-0000-4000-8000-000000000022'),
  ];
  for (const key of keys) {
    fake.seed(key, '{}');
  }
  assert.deepEqual(await makeStore(fake, { pageSize: 1 }).listKeys(), keys);

  const emptyFake = new FakeCos();
  assert.deepEqual(await makeStore(emptyFake).listKeys(), []);
  assert.equal(emptyFake.listCalls.length, 1);
});

test('constructor validates the COS client and page size', () => {
  assert.equal(DEFAULT_PAGE_SIZE, 1000);
  assert.throws(() => new CosInstallationStore(), TypeError);
  assert.throws(
    () =>
      makeStore({
        getObject() {},
        putObject() {},
      }),
    TypeError
  );
  assert.throws(() => makeStore(new FakeCos(), { pageSize: 0 }), RangeError);
  assert.throws(() => makeStore(new FakeCos(), { pageSize: 1001 }), RangeError);
  assert.throws(() => makeStore(new FakeCos(), { pageSize: 1.5 }), RangeError);
});
