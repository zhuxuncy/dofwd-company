import { createDb, loadRuntimeConfig } from '@dofwd-company/db';
import { buildApp } from './app.js';
import { RedisService } from './services/redis.js';
import { StorageService } from './services/s3.js';

const config = loadRuntimeConfig();
const dbHandle = createDb(config.databaseUrl);
const redis = new RedisService({
  host: config.redisHost,
  port: config.redisPort,
  password: config.redisPassword,
  prefix: config.redisPrefix,
});
const storage = new StorageService({
  endpoint: config.s3Endpoint,
  bucket: config.s3Bucket,
  accessKey: config.s3AccessKey,
  secretKey: config.s3SecretKey,
});

const app = await buildApp({
  dbHandle,
  redis,
  storage,
  sessionSecret: config.sessionSecret,
  registrationMode: config.registrationMode,
  runtimeMeta: {
    apiPort: config.apiPort,
    gatewayPort: config.gatewayPort,
    s3Bucket: config.s3Bucket,
  },
});

const apiHost = process.env.DOFWD_COMPANY_API_HOST || '127.0.0.1';
await app.listen({ host: apiHost, port: config.apiPort });
console.log(`dofwd-company API 已就绪：http://${apiHost}:${config.apiPort}`);

async function shutdown() {
  await app.close();
  await redis.close();
  storage.destroy();
  await dbHandle.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
