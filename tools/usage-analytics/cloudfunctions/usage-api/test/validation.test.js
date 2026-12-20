'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ACTIVE_10D_MS,
  ACTIVE_1D_MS,
  INSTALLATION_KEY_PREFIX,
  keyForInstallation,
  normalizeInstallationId,
  parseCanonicalIso,
  parseInstallationKey,
  parseStoredRecord,
} = require('../src/validation');

const UUID_A = '550e8400-e29b-41d4-a716-446655440000';
const UUID_A_UPPER = UUID_A.toUpperCase();
const UUID_V7 = '018f6f1e-7b7a-7cc1-9f1a-2b3c4d5e6f70';

test('UUID normalization accepts canonical UUIDs and lowercases them', () => {
  assert.equal(normalizeInstallationId(UUID_A), UUID_A);
  assert.equal(normalizeInstallationId(UUID_A_UPPER), UUID_A);
  assert.equal(normalizeInstallationId(UUID_V7), UUID_V7);
});

test('UUID validation rejects malformed or non-canonical values', () => {
  const invalid = [
    null,
    undefined,
    123,
    true,
    {},
    [],
    '',
    'not-a-uuid',
    UUID_A.replace(/-/g, ''),
    `${UUID_A}0`,
    UUID_A.slice(0, -1),
    `${UUID_A} `,
    ` ${UUID_A}`,
    `../${UUID_A}`,
    '00000000-0000-0000-0000-000000000000',
    '550e8400-e29b-01d4-a716-446655440000',
    '550e8400-e29b-91d4-a716-446655440000',
    '550e8400-e29b-41d4-0716-446655440000',
    '550e8400-e29b-41d4-c716-446655440000',
  ];

  for (const value of invalid) {
    assert.equal(normalizeInstallationId(value), null, `expected invalid: ${value}`);
  }
});

test('installation keys round-trip and reject stray keys', () => {
  const key = keyForInstallation(UUID_A);
  assert.equal(key, `${INSTALLATION_KEY_PREFIX}${UUID_A}.json`);
  assert.equal(parseInstallationKey(key), UUID_A);
  assert.equal(
    keyForInstallation(UUID_A_UPPER),
    `${INSTALLATION_KEY_PREFIX}${UUID_A}.json`
  );

  const invalidKeys = [
    null,
    undefined,
    123,
    '',
    INSTALLATION_KEY_PREFIX,
    `${INSTALLATION_KEY_PREFIX}${UUID_A}`,
    `${INSTALLATION_KEY_PREFIX}${UUID_A}.json.tmp`,
    `${INSTALLATION_KEY_PREFIX}${UUID_A_UPPER}.json`,
    `${INSTALLATION_KEY_PREFIX}nested/${UUID_A}.json`,
    `other/${UUID_A}.json`,
  ];
  for (const value of invalidKeys) {
    assert.equal(parseInstallationKey(value), null, `expected invalid key: ${value}`);
  }
});

test('canonical ISO timestamps are parsed strictly', () => {
  const iso = '2026-06-15T12:00:00.000Z';
  assert.equal(parseCanonicalIso(iso), Date.parse(iso));

  const invalid = [
    null,
    123,
    '',
    '2026-06-15T12:00:00Z',
    '2026-06-15T12:00:00.000+00:00',
    '2026-06-15T12:00:00.000z',
    '2026-02-30T12:00:00.000Z',
    '2026-13-01T00:00:00.000Z',
    'not-a-date',
  ];
  for (const value of invalid) {
    assert.equal(parseCanonicalIso(value), null, `expected invalid timestamp: ${value}`);
  }
});

test('stored records require valid firstSeen and non-decreasing lastSeen', () => {
  const firstSeen = '2026-06-01T00:00:00.000Z';
  const lastSeen = '2026-06-15T12:00:00.000Z';
  const parsed = parseStoredRecord(JSON.stringify({ firstSeen, lastSeen }));
  assert.deepEqual(parsed, {
    firstSeen,
    lastSeen,
    firstSeenMs: Date.parse(firstSeen),
    lastSeenMs: Date.parse(lastSeen),
  });

  const withExtraField = parseStoredRecord(
    JSON.stringify({ firstSeen, lastSeen, futureField: true })
  );
  assert.ok(withExtraField);
  assert.equal(withExtraField.lastSeen, lastSeen);

  const invalid = [
    null,
    undefined,
    '{not-json',
    '',
    'null',
    '[]',
    '"text"',
    JSON.stringify({ firstSeen }),
    JSON.stringify({ lastSeen }),
    JSON.stringify({ firstSeen: 'bad', lastSeen }),
    JSON.stringify({ firstSeen, lastSeen: 'bad' }),
    JSON.stringify({ firstSeen: lastSeen, lastSeen: firstSeen }),
  ];
  for (const raw of invalid) {
    assert.equal(parseStoredRecord(raw), null, `expected bad record: ${raw}`);
  }
});

test('activity windows are 1 day and 10 days in milliseconds', () => {
  assert.equal(ACTIVE_1D_MS, 24 * 60 * 60 * 1000);
  assert.equal(ACTIVE_10D_MS, 10 * ACTIVE_1D_MS);
});
