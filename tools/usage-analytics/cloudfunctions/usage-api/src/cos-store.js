'use strict';

const { INSTALLATION_KEY_PREFIX } = require('./validation');

const DEFAULT_PAGE_SIZE = 1000;
const MAX_PAGE_SIZE = 1000;

function isNotFound(error) {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const code = error.code !== undefined ? error.code : error.Code;
  if (code !== undefined && code !== null) {
    if (typeof code !== 'string') {
      return false;
    }
    const normalized = code.toLowerCase();
    return normalized === 'nosuchkey' || normalized === 'nosuchobject';
  }

  const status = error.statusCode !== undefined ? error.statusCode : error.status;
  return status === 404;
}

function bodyToText(body) {
  if (typeof body === 'string') {
    return body;
  }
  if (Buffer.isBuffer(body)) {
    return body.toString('utf8');
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString('utf8');
  }
  return '';
}

function isTruncated(data) {
  if (!data) {
    return false;
  }
  return (
    data.IsTruncated === true ||
    (typeof data.IsTruncated === 'string' &&
      data.IsTruncated.toLowerCase() === 'true')
  );
}

class CosInstallationStore {
  constructor({
    cos,
    bucket,
    region,
    prefix = INSTALLATION_KEY_PREFIX,
    pageSize = DEFAULT_PAGE_SIZE,
  } = {}) {
    if (
      !cos ||
      typeof cos.getObject !== 'function' ||
      typeof cos.putObject !== 'function' ||
      typeof cos.getBucket !== 'function'
    ) {
      throw new TypeError(
        'cos client must implement getObject, putObject, and getBucket'
      );
    }
    if (typeof bucket !== 'string' || bucket.trim().length === 0) {
      throw new TypeError('bucket must be a non-empty string');
    }
    if (typeof region !== 'string' || region.trim().length === 0) {
      throw new TypeError('region must be a non-empty string');
    }
    if (typeof prefix !== 'string' || prefix.length === 0) {
      throw new TypeError('prefix must be a non-empty string');
    }
    if (
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > MAX_PAGE_SIZE
    ) {
      throw new RangeError(`pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}`);
    }

    this.cos = cos;
    this.bucket = bucket;
    this.region = region;
    this.prefix = prefix;
    this.pageSize = pageSize;
  }

  _call(method, params) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const callback = (error, data) => {
        if (settled) {
          return;
        }
        settled = true;
        if (error) {
          reject(error);
        } else {
          resolve(data);
        }
      };

      try {
        this.cos[method](params, callback);
      } catch (error) {
        callback(error);
      }
    });
  }

  async getText(key) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new TypeError('key must be a non-empty string');
    }

    let data;
    try {
      data = await this._call('getObject', {
        Bucket: this.bucket,
        Region: this.region,
        Key: key,
      });
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }

    return bodyToText(data && data.Body);
  }

  async putText(key, text) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new TypeError('key must be a non-empty string');
    }
    if (typeof text !== 'string') {
      throw new TypeError('text must be a string');
    }

    await this._call('putObject', {
      Bucket: this.bucket,
      Region: this.region,
      Key: key,
      Body: text,
      ContentType: 'application/json; charset=utf-8',
      CacheControl: 'no-store',
    });
  }

  async listKeys() {
    const keys = [];
    let marker;

    for (;;) {
      const params = {
        Bucket: this.bucket,
        Region: this.region,
        Prefix: this.prefix,
        MaxKeys: this.pageSize,
      };
      if (marker !== undefined) {
        params.Marker = marker;
      }

      const data = await this._call('getBucket', params);
      const contents =
        data && Array.isArray(data.Contents) ? data.Contents : [];

      for (const entry of contents) {
        if (entry && typeof entry.Key === 'string') {
          keys.push(entry.Key);
        }
      }

      if (!isTruncated(data)) {
        break;
      }

      const lastEntry = contents.length > 0 ? contents[contents.length - 1] : null;
      const lastKey =
        lastEntry && typeof lastEntry.Key === 'string' && lastEntry.Key.length > 0
          ? lastEntry.Key
          : null;
      const reportedNext =
        data &&
        typeof data.NextMarker === 'string' &&
        data.NextMarker.length > 0
          ? data.NextMarker
          : null;
      const nextMarker = reportedNext || lastKey;

      if (nextMarker === null) {
        throw new Error('COS listing is truncated without a next marker');
      }
      if (nextMarker === marker) {
        throw new Error('COS listing marker did not advance');
      }
      marker = nextMarker;
    }

    return keys;
  }
}

module.exports = {
  CosInstallationStore,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
};
