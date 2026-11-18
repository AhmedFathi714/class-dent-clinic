import { afterEach,expect,it,vi } from 'vitest'
import { operationalRecoveryApi } from './operationalRecoveryApi'
afterEach(()=>vi.unstubAllGlobals())
it('expires the session when an availability read or mutation receives401',async()=>{
 const target=new EventTarget();vi.stubGlobal('window',target);let expirations=0;target.addEventListener('classdent:session-expired',()=>{expirations++})
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:{code:'AUTH_UNAUTHENTICATED'}}),{status:401,headers:{'Content-Type':'application/json'}})))
 await expect(operationalRecoveryApi.schedule('synthetic-token','synthetic-doctor','2026-10-19')).rejects.toMatchObject({status:401,code:'AUTH_UNAUTHENTICATED'})
 await expect(operationalRecoveryApi.cancelException('synthetic-token','synthetic-doctor','synthetic-exception',1)).rejects.toMatchObject({status:401,code:'AUTH_UNAUTHENTICATED'})
 expect(expirations).toBe(2)
})
