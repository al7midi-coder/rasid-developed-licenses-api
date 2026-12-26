import Fastify from 'fastify';
import { describe,it,expect } from 'vitest';
import { madarGateway } from './madar-gateway.js';
describe('isolated MADAR synthetic gateway',()=>{
  it('checks prefix, auth, exact input, fixture shape and quota',async()=>{
    const oldMode=process.env.MADAR_GATEWAY_MODE,oldToken=process.env.MADAR_STAGING_TOKEN;
    const app=Fastify(),off=Fastify();
    const prefix='/api/v1/madar-staging',token='ab'.repeat(32);
    try {
      delete process.env.MADAR_GATEWAY_MODE;
      await off.register(madarGateway,{prefix});
      expect((await off.inject(prefix+'/health')).statusCode).toBe(503);
      process.env.MADAR_GATEWAY_MODE='synthetic';process.env.MADAR_STAGING_TOKEN=token;
      await app.register(madarGateway,{prefix});
      const headers={authorization:'Bearer '+token};
      const url=prefix+'/v1/rasid/permit/lookup';
      expect((await app.inject({method:'POST',url,payload:{permit_number:'1001'}})).statusCode).toBe(401);
      const hit=await app.inject({method:'POST',url,headers,payload:{permit_number:'1001'}});
      expect(hit.statusCode).toBe(200);
      expect(hit.json()).toEqual({status:'ok',source:'RASID_STAGING_FIXTURE',schema:'developed_rows_v1',permit:{id:'1001',department:'TEST',internal_status:'تحت الإجراء',closure_request_status:'مغلق أوليًا'}});
      const missing=await app.inject({method:'POST',url,headers,payload:{permit_number:'9999'}});
      expect(missing.json().permit).toBeNull();
      expect((await app.inject({method:'POST',url,headers,payload:{permit_number:'1001',extra:true}})).statusCode).toBe(400);
      // Unsupported route checked in separate off instance below; quota isolated.
      for(let i=0;i<27;i++)expect((await app.inject({url:prefix+'/health',headers})).statusCode).toBe(200);
      expect((await app.inject({url:prefix+'/health',headers})).statusCode).toBe(429);
      const isolated=Fastify();
      try { await isolated.register(madarGateway,{prefix});
        expect((await isolated.inject({method:'POST',url:prefix+'/close',headers})).statusCode).toBe(404);
      } finally { await isolated.close(); }
    }finally{
      await app.close();await off.close();
      if(oldMode===undefined)delete process.env.MADAR_GATEWAY_MODE;else process.env.MADAR_GATEWAY_MODE=oldMode;
      if(oldToken===undefined)delete process.env.MADAR_STAGING_TOKEN;else process.env.MADAR_STAGING_TOKEN=oldToken;
    }
  });
});
