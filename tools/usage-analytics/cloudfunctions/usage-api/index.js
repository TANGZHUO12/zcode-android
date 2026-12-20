'use strict';

const http = require('http');
const COS = require('cos-nodejs-sdk-v5');
const { ConfigError, loadConfig } = require('./src/config');
const { CosInstallationStore } = require('./src/cos-store');
const { UsageService } = require('./src/usage-service');
const { createRequestHandler } = require('./src/app');

const PORT = 9000;
const HOST = '0.0.0.0';

function main() {
  const config = loadConfig(process.env);
  const cos = new COS({
    SecretId: config.secretId,
    SecretKey: config.secretKey,
  });
  const store = new CosInstallationStore({
    cos,
    bucket: config.bucket,
    region: config.region,
  });
  const service = new UsageService({ store });
  const handler = createRequestHandler({ service, readKey: config.readKey });
  const server = http.createServer(handler);

  server.listen(PORT, HOST, () => {
    console.log(`usage-api listening on ${HOST}:${PORT}`);
  });
  return server;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`usage-api configuration error: ${error.message}`);
    } else {
      console.error('usage-api failed to start');
    }
    process.exit(1);
  }
}

module.exports = { main };
