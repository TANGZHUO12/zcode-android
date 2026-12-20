'use strict';

class KeyedMutex {
  constructor() {
    this._tails = new Map();
  }

  async run(key, task) {
    if (typeof task !== 'function') {
      throw new TypeError('task must be a function');
    }

    const previous = this._tails.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this._tails.set(key, tail);

    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this._tails.get(key) === tail) {
        this._tails.delete(key);
      }
    }
  }

  get size() {
    return this._tails.size;
  }
}

module.exports = { KeyedMutex };
