import Fastify from 'fastify';
import { madarGateway } from './routes/madar-gateway.js';

// Independent fixture process: no database, config, migrations or background sync.
if (process.env.MADAR_GATEWAY_MODE !== 'synthetic' ||
    !/^[a-f0-9]{64}$/.test(process.env.MADAR_STAGING_TOKEN || '') ||
    new Set(process.env.MADAR_STAGING_TOKEN || '').size < 2) {
  throw new Error('Explicit synthetic mode and distinct random token required');
}
const port = Number(process.env.MADAR_STAGING_PORT || '8766');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port');
const app = Fastify({logger:false,bodyLimit:512,requestTimeout:10000});
await app.register(madarGateway,{prefix:'/api/v1/madar-staging'});
for (const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,()=>{void app.close();});
await app.listen({host:'127.0.0.1',port});
