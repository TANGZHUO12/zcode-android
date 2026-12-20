'use strict';

const REQUIRED_COS_ENV = Object.freeze([
  'COS_SECRET_ID',
  'COS_SECRET_KEY',
  'COS_BUCKET',
  'COS_REGION',
]);
const REQUIRED_USAGE_ENV = Object.freeze(['USAGE_READ_KEY']);
const REQUIRED_ENV = Object.freeze([
  ...REQUIRED_COS_ENV,
  ...REQUIRED_USAGE_ENV,
]);

class ConfigError extends Error {
  constructor(variable) {
    super(`Missing required environment variable: ${variable}`);
    this.name = 'ConfigError';
    this.code = 'CONFIG_MISSING_ENV';
    this.variable = variable;
  }
}

function loadConfig(env) {
  const source = env || {};
  const values = {};

  for (const name of REQUIRED_ENV) {
    const value = source[name];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new ConfigError(name);
    }
    values[name] = value;
  }

  return Object.freeze({
    secretId: values.COS_SECRET_ID,
    secretKey: values.COS_SECRET_KEY,
    bucket: values.COS_BUCKET,
    region: values.COS_REGION,
    readKey: values.USAGE_READ_KEY,
  });
}

module.exports = {
  ConfigError,
  REQUIRED_COS_ENV,
  REQUIRED_ENV,
  REQUIRED_USAGE_ENV,
  loadConfig,
};
