import { createDb, deriveGatewayInternalToken, loadRuntimeConfig } from '@dofwd-company/db';
import { buildGatewayServer } from './server.js';

export { decryptSecret, encryptSecret, maskApiKeyHint } from './crypto.js';
export { buildGatewayServer } from './server.js';

const config = loadRuntimeConfig();
const keyReady = /^[a-f0-9]{64}$/.test(config.gatewayMasterKey);
if (!keyReady) {
  throw new Error('gateway-master-key 无效，请检查 .local/storage/gateway-master-key');
}

const dbHandle = createDb(config.databaseUrl);
const internalToken = deriveGatewayInternalToken(config.sessionSecret);
const server = buildGatewayServer({
  db: dbHandle.db,
  masterKeyHex: config.gatewayMasterKey,
  internalToken,
});

server.listen(config.gatewayPort, '127.0.0.1', () => {
  console.log(`dofwd-company Model Gateway 已就绪：http://127.0.0.1:${config.gatewayPort}`);
});

async function shutdown() {
  server.close(async () => {
    await dbHandle.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
