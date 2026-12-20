'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('scf_bootstrap matches the Nodejs18.15 HTTP Function contract', () => {
  const bootstrapPath = path.join(ROOT, 'scf_bootstrap');
  const stat = fs.statSync(bootstrapPath);
  assert.ok(stat.isFile());
  assert.ok((stat.mode & 0o111) !== 0, 'scf_bootstrap must be executable');

  const content = fs.readFileSync(bootstrapPath, 'utf8');
  assert.equal(content, '#!/bin/bash\nexec /var/lang/node18/bin/node index.js\n');
  assert.equal(content.includes('\r'), false);
});

test('package uses CommonJS, listens on 9000, and bundles the official COS SDK', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')
  );
  assert.equal(pkg.type, undefined);
  assert.equal(pkg.main, 'index.js');
  assert.equal(typeof pkg.dependencies['cos-nodejs-sdk-v5'], 'string');
  assert.ok(pkg.dependencies['cos-nodejs-sdk-v5'].length > 0);

  const sdkPackagePath = path.join(
    ROOT,
    'node_modules',
    'cos-nodejs-sdk-v5',
    'package.json'
  );
  assert.ok(fs.existsSync(sdkPackagePath));
  const sdkPkg = JSON.parse(fs.readFileSync(sdkPackagePath, 'utf8'));
  assert.equal(sdkPkg.name, 'cos-nodejs-sdk-v5');

  const indexSource = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
  assert.match(indexSource, /PORT = 9000/);
  assert.match(indexSource, /http\.createServer/);
  assert.match(
    indexSource,
    /createRequestHandler\(\{\s*service,\s*readKey:\s*config\.readKey\s*\}\)/
  );
  assert.equal(indexSource.includes('exports.main'), false);
  assert.equal(/require\(['"]\.\/src\/app['"]\)/.test(indexSource), true);
});
