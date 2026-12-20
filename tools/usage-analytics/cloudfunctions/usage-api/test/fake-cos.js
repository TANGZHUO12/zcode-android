'use strict';

class FakeCos {
  constructor(options = {}) {
    this.objects = new Map();
    this.getCalls = [];
    this.putCalls = [];
    this.listCalls = [];
    this.delayMs = options.delayMs || 0;
    this.bodyAsString = Boolean(options.bodyAsString);
    this.omitNextMarker = Boolean(options.omitNextMarker);
    this.stringTruncated = Boolean(options.stringTruncated);
    this.failGet = false;
    this.failPut = false;
    this.failList = false;

    if (options.objects) {
      for (const [key, value] of Object.entries(options.objects)) {
        this.seed(key, value);
      }
    }
  }

  _schedule(fn) {
    if (this.delayMs > 0) {
      setTimeout(fn, this.delayMs);
    } else {
      queueMicrotask(fn);
    }
  }

  _makeError(code, statusCode, message) {
    const error = new Error(message || code);
    error.code = code;
    error.statusCode = statusCode;
    return error;
  }

  seed(key, value) {
    let buffer;
    if (Buffer.isBuffer(value)) {
      buffer = Buffer.from(value);
    } else if (typeof value === 'string') {
      buffer = Buffer.from(value, 'utf8');
    } else {
      buffer = Buffer.from(JSON.stringify(value), 'utf8');
    }
    this.objects.set(key, buffer);
  }

  getText(key) {
    const value = this.objects.get(key);
    return value === undefined ? undefined : value.toString('utf8');
  }

  keys(prefix) {
    return Array.from(this.objects.keys())
      .filter((key) => (prefix === undefined ? true : key.startsWith(prefix)))
      .sort();
  }

  getObject(params, callback) {
    this.getCalls.push({
      Bucket: params.Bucket,
      Region: params.Region,
      Key: params.Key,
    });

    this._schedule(() => {
      if (this.failGet) {
        callback(this._makeError('InternalError', 500, 'simulated get failure'));
        return;
      }

      const value = this.objects.get(params.Key);
      if (value === undefined) {
        callback(this._makeError('NoSuchKey', 404, 'missing object'));
        return;
      }

      callback(null, {
        Body: this.bodyAsString ? value.toString('utf8') : Buffer.from(value),
        statusCode: 200,
        headers: {},
      });
    });
  }

  putObject(params, callback) {
    const bodyBuffer = Buffer.isBuffer(params.Body)
      ? Buffer.from(params.Body)
      : Buffer.from(String(params.Body), 'utf8');

    this.putCalls.push({
      Bucket: params.Bucket,
      Region: params.Region,
      Key: params.Key,
      Body: bodyBuffer.toString('utf8'),
      ContentType: params.ContentType,
      CacheControl: params.CacheControl,
    });

    this._schedule(() => {
      if (this.failPut) {
        callback(this._makeError('InternalError', 500, 'simulated put failure'));
        return;
      }

      this.objects.set(params.Key, bodyBuffer);
      callback(null, {
        ETag: `"fake-etag-${this.putCalls.length}"`,
        statusCode: 200,
        headers: {},
      });
    });
  }

  getBucket(params, callback) {
    this.listCalls.push({
      Bucket: params.Bucket,
      Region: params.Region,
      Prefix: params.Prefix,
      Marker: params.Marker,
      MaxKeys: params.MaxKeys,
    });

    this._schedule(() => {
      if (this.failList) {
        callback(this._makeError('InternalError', 500, 'simulated list failure'));
        return;
      }

      const prefix = typeof params.Prefix === 'string' ? params.Prefix : '';
      const maxKeys =
        Number.isInteger(params.MaxKeys) && params.MaxKeys > 0
          ? Math.min(params.MaxKeys, 1000)
          : 1000;
      const allKeys = this.keys(prefix);

      let start = 0;
      if (typeof params.Marker === 'string' && params.Marker.length > 0) {
        start = allKeys.findIndex((key) => key > params.Marker);
        if (start === -1) {
          start = allKeys.length;
        }
      }

      const pageKeys = allKeys.slice(start, start + maxKeys);
      const truncated = start + pageKeys.length < allKeys.length;
      const contents = pageKeys.map((Key) => ({
        Key,
        Size: this.objects.get(Key).length,
        ETag: '"fake-etag"',
      }));

      const result = {
        Contents: contents,
        IsTruncated: this.stringTruncated ? String(truncated) : truncated,
        statusCode: 200,
        headers: {},
      };
      if (truncated && !this.omitNextMarker && pageKeys.length > 0) {
        result.NextMarker = pageKeys[pageKeys.length - 1];
      }
      callback(null, result);
    });
  }
}

module.exports = { FakeCos };
