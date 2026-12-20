'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ConfigError,
  REQUIRED_ENV,
  REQUIRED_USAGE_ENV,
  loadConfig,
} = require('../src/config');

function makeEnv() {
  return {
    COS_SECRET_ID: 'test-secret-id-value',
    COS_SECRET_KEY: 'test-secret-key-value',
    COS_BUCKET: 'usage-test-1250000000',
    COS_REGION: 'ap-guangzhou',
    USAGE_READ_KEY: 'test-read-key-value',
  };
}

test('loadConfig reads all COS and usage read-key settings from the environment', () => {
  const env = makeEnv();
  const config = loadConfig(env);
  assert.deepEqual(config, {
    secretId: 'test-secret-id-value',
    secretKey: 'test-secret-key-value',
    bucket: 'usage-test-1250000000',
    region: 'ap-guangzhou',
    readKey: 'test-read-key-value',
  });
  assert.equal(env.COS_SECRET_ID, 'test-secret-id-value');
  assert.equal(env.USAGE_READ_KEY, 'test-read-key-value');
});

test('USAGE_READ_KEY is a required environment variable', () => {
  assert.deepEqual(REQUIRED_USAGE_ENV, ['USAGE_READ_KEY']);
  assert.ok(REQUIRED_ENV.includes('USAGE_READ_KEY'));

  for (const replacement of [undefined, '', '   ']) {
    const env = makeEnv();
    env.USAGE_READ_KEY = replacement;
    assert.throws(
      () => loadConfig(env),
      (error) => {
        assert.ok(error instanceof ConfigError);
        assert.equal(error.code, 'CONFIG_MISSING_ENV');
        assert.equal(error.variable, 'USAGE_READ_KEY');
        assert.match(error.message, /USAGE_READ_KEY/);
        assert.equal(error.message.includes('test-read-key-value'), false);
        return true;
      }
    );
  }
});

test('loadConfig rejects every missing or blank required variable without leaking values', () => {
  for (const name of REQUIRED_ENV) {
    for (const replacement of [undefined, '', '   ']) {
      const env = makeEnv();
      env[name] = replacement;
      assert.throws(
        () => loadConfig(env),
        (error) => {
          assert.ok(error instanceof ConfigError);
          assert.equal(error.code, 'CONFIG_MISSING_ENV');
          assert.equal(error.variable, name);
          assert.match(error.message, new RegExp(name));
          assert.equal(error.message.includes('test-secret-key-value'), false);
          assert.equal(error.message.includes('test-secret-id-value'), false);
          assert.equal(error.message.includes('test-read-key-value'), false);
          return true;
        }
      );
    }
  }
});

test('loadConfig rejects an empty environment', () => {
  assert.throws(() => loadConfig({}), ConfigError);
  assert.throws(() => loadConfig(undefined), ConfigError);
});
