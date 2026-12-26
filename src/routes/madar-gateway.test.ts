import Fastify from 'fastify';
import { describe,it,expect } from 'vitest';
import { madarGateway } from './madar-gateway.js';
describe('MADAR synthetic gateway',()=>{
  it('fails closed and protects synthetic reads',async()=>{
    const oldMode=process.env.MADAR_GATEWAY_MODE, oldToken=process.env.MADAR_STAGING_TOKEN;
    const app=Fastify(), off=Fastify();
    try {
      delete process.env.MADAR_GATEWAY_MODE;
      await off.register(madarGateway);
      expect((await off.inject('/health')).statusCode).toBe(503);
      process.env.MADAR_GATEWAY_MODE='synthetic';process.env.MADAR_STAGING_TOKEN='a'.repeat(64);
      await app.register(madarGateway);
      expect((await app.inject('/licenses')).statusCode).toBe(401);
      const headers={authorization:'Bearer '+'a'.repeat(64)};
      const result=await app.inject({url:'/licenses',headers});
      expect(result.statusCode).toBe(200);
      expect(result.json().rows[0].license_number).toBe('TEST-001');
      expect((await app.inject({method:'POST',url:'/licenses',headers})).statusCode).toBe(404);
      for(let i=0;i<29;i++) expect((await app.inject({url:'/health',headers})).statusCode).toBe(200);
      expect((await app.inject({url:'/health',headers})).statusCode).toBe(429);
    } finally {
      await app.close();await off.close();
      if(oldMode===undefined)delete process.env.MADAR_GATEWAY_MODE;else process.env.MADAR_GATEWAY_MODE=oldMode;
      if(oldToken===undefined)delete process.env.MADAR_STAGING_TOKEN;else process.env.MADAR_STAGING_TOKEN=oldToken;
    }
  });
});
