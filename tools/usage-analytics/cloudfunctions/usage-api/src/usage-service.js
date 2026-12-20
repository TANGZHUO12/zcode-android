'use strict';

const { KeyedMutex } = require('./keyed-mutex');
const {
  ACTIVE_1D_MS,
  ACTIVE_10D_MS,
  keyForInstallation,
  normalizeInstallationId,
  parseInstallationKey,
  parseStoredRecord,
} = require('./validation');

function invalidInstallationIdError() {
  const error = new Error('Invalid installationId');
  error.code = 'invalid_installation_id';
  return error;
}

async function mapWithConcurrency(items, limit, worker) {
  if (items.length === 0) {
    return [];
  }

  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await worker(items[index], index);
    }
  }

  const workerCount = Math.min(limit, items.length);
  const workers = [];
  for (let i = 0; i < workerCount; i += 1) {
    workers.push(runWorker());
  }
  await Promise.all(workers);
  return results;
}

class UsageService {
  constructor({ store, clock = Date.now, readConcurrency = 10 } = {}) {
    if (
      !store ||
      typeof store.getText !== 'function' ||
      typeof store.putText !== 'function' ||
      typeof store.listKeys !== 'function'
    ) {
      throw new TypeError('store must implement getText, putText, and listKeys');
    }
    if (typeof clock !== 'function') {
      throw new TypeError('clock must be a function');
    }
    if (!Number.isInteger(readConcurrency) || readConcurrency < 1) {
      throw new RangeError('readConcurrency must be a positive integer');
    }

    this.store = store;
    this.clock = clock;
    this.readConcurrency = readConcurrency;
    this.mutex = new KeyedMutex();
  }

  _nowMs() {
    const value = this.clock();
    if (!Number.isFinite(value)) {
      throw new Error('clock must return a finite millisecond timestamp');
    }
    return value;
  }

  async report(rawInstallationId) {
    const installationId = normalizeInstallationId(rawInstallationId);
    if (installationId === null) {
      throw invalidInstallationIdError();
    }

    return this.mutex.run(installationId, async () => {
      const key = keyForInstallation(installationId);
      const raw = await this.store.getText(key);
      const existing = raw === null ? null : parseStoredRecord(raw);
      const nowMs = this._nowMs();
      const nowIso = new Date(nowMs).toISOString();

      let firstSeen = nowIso;
      let lastSeen = nowIso;
      if (existing !== null) {
        firstSeen = existing.firstSeen;
        lastSeen = new Date(
          Math.max(existing.lastSeenMs, nowMs)
        ).toISOString();
      }

      const record = { firstSeen, lastSeen };
      await this.store.putText(key, JSON.stringify(record));
      return record;
    });
  }

  async summary() {
    const nowMs = this._nowMs();
    const listedKeys = await this.store.listKeys();

    const ids = new Set();
    for (const key of listedKeys) {
      const id = parseInstallationKey(key);
      if (id !== null) {
        ids.add(id);
      }
    }
    const keys = Array.from(ids, (id) => keyForInstallation(id));

    const parsedRecords = await mapWithConcurrency(
      keys,
      this.readConcurrency,
      async (key) => {
        const raw = await this.store.getText(key);
        if (raw === null) {
          return null;
        }
        return parseStoredRecord(raw);
      }
    );

    let total = 0;
    let active1d = 0;
    let active10d = 0;

    for (const record of parsedRecords) {
      if (record === null) {
        continue;
      }
      total += 1;
      const ageMs = nowMs - record.lastSeenMs;
      if (ageMs <= ACTIVE_1D_MS) {
        active1d += 1;
      }
      if (ageMs <= ACTIVE_10D_MS) {
        active10d += 1;
      }
    }

    return {
      total,
      active1d,
      active10d,
      generatedAt: new Date(nowMs).toISOString(),
    };
  }
}

module.exports = { UsageService };
