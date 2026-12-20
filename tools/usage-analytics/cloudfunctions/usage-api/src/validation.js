'use strict';

const INSTALLATION_KEY_PREFIX = 'usage-analytics/v1/installations/';
const INSTALLATION_KEY_SUFFIX = '.json';
const REPORT_PATH = '/v1/usage/report';
const SUMMARY_PATH = '/v1/usage/summary';
const MAX_BODY_BYTES = 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_1D_MS = DAY_MS;
const ACTIVE_10D_MS = 10 * DAY_MS;

// Canonical 8-4-4-4-12 UUID, RFC 9562 versions 1-8 and variant 8/9/a/b.
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CANONICAL_ISO_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function normalizeInstallationId(value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    return null;
  }
  return value.toLowerCase();
}

function keyForInstallation(installationId) {
  const normalized = normalizeInstallationId(installationId);
  if (normalized === null) {
    throw new TypeError('Invalid installationId');
  }
  return `${INSTALLATION_KEY_PREFIX}${normalized}${INSTALLATION_KEY_SUFFIX}`;
}

function parseInstallationKey(key) {
  if (
    typeof key !== 'string' ||
    !key.startsWith(INSTALLATION_KEY_PREFIX) ||
    !key.endsWith(INSTALLATION_KEY_SUFFIX)
  ) {
    return null;
  }

  const rawId = key.slice(
    INSTALLATION_KEY_PREFIX.length,
    key.length - INSTALLATION_KEY_SUFFIX.length
  );
  const normalized = normalizeInstallationId(rawId);
  if (normalized === null || normalized !== rawId) {
    return null;
  }
  return normalized;
}

function parseCanonicalIso(value) {
  if (typeof value !== 'string' || !CANONICAL_ISO_PATTERN.test(value)) {
    return null;
  }

  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    return null;
  }

  if (new Date(ms).toISOString() !== value) {
    return null;
  }
  return ms;
}

function parseStoredRecord(raw) {
  if (typeof raw !== 'string') {
    return null;
  }

  let value;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return null;
  }

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const firstSeenMs = parseCanonicalIso(value.firstSeen);
  const lastSeenMs = parseCanonicalIso(value.lastSeen);
  if (
    firstSeenMs === null ||
    lastSeenMs === null ||
    lastSeenMs < firstSeenMs
  ) {
    return null;
  }

  return {
    firstSeen: value.firstSeen,
    lastSeen: value.lastSeen,
    firstSeenMs,
    lastSeenMs,
  };
}

module.exports = {
  ACTIVE_1D_MS,
  ACTIVE_10D_MS,
  DAY_MS,
  INSTALLATION_KEY_PREFIX,
  INSTALLATION_KEY_SUFFIX,
  MAX_BODY_BYTES,
  REPORT_PATH,
  SUMMARY_PATH,
  keyForInstallation,
  normalizeInstallationId,
  parseCanonicalIso,
  parseInstallationKey,
  parseStoredRecord,
};
