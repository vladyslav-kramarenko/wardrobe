import test from 'node:test';
import assert from 'node:assert/strict';
import {Miniflare} from 'miniflare';
import {readFileSync} from 'node:fs';
import {hash,pkce} from '../src/security.mjs';
const origin='https://dev-wardrobe.example.test';
test('Worker runtime: health, OAuth discovery and challenge, fail-closed alternate host',async()=>{
 const vars={RUNTIME_MODE:'preview',APP_ORIGIN:origin,GOOGLE_CLIENT_ID:'synthetic',GOOGLE_CLIENT_SECRET:'synthetic',DEV_ALLOWED_EMAILS:'a@example.test'};
 const mf=new Miniflare({workers:[{config:{name:'wardrobe-test',type:'worker',compatibilityDate:'2026-09-18',compatibilityFlags:['nodejs_compat'],
   manifest:{mainModule:'index.js',modulesRoot:process.cwd()+'/dist',modules:{'index.js':{type:'esm',contents:readFileSync('dist/index.js','utf8')}}},
   env:{...Object.fromEntries(Object.entries(vars).map(([k,v])=>[k,{type:'text',value:v}])),DB:{type:'d1',id:'test-db'},OAUTH_KV:{type:'kv',id:'test-kv'},MEDIA:{type:'r2',name:'test-media'}}
 }}]});
 try{
  const db=await mf.getD1Database('DB');
  const sql=readFileSync('migrations/0001_initial.sql','utf8');
  for(const statement of sql.split(/;\s*(?=(?:CREATE|PRAGMA|$))/i).map(s=>s.trim()).filter(Boolean))await db.prepare(statement).run();
  const health=await mf.dispatchFetch(origin+'/health');assert.equal(health.status,200);assert.equal((await health.json()).configured,true);
  const browse=await mf.dispatchFetch(origin+'/');assert.equal(browse.status,200);assert.match(await browse.text(),/Continue with Google/);
  assert.equal(browse.headers.get('referrer-policy'),'same-origin');
  assert.match(browse.headers.get('content-security-policy'),/form-action 'self' https:\/\/accounts\.google\.com;/);
  for(const rejectedOrigin of ['null','https://other.example.test',undefined]){
   const rejected=await mf.dispatchFetch(origin+'/auth/login',{method:'POST',headers:rejectedOrigin===undefined?{}:{origin:rejectedOrigin},redirect:'manual'});
   assert.equal(rejected.status,403);
  }
  const login=await mf.dispatchFetch(origin+'/auth/login',{method:'POST',headers:{origin},redirect:'manual'});
  assert.equal(login.status,303);assert.equal(login.headers.get('referrer-policy'),'no-referrer');
  const google=new URL(login.headers.get('location'));assert.equal(google.origin,'https://accounts.google.com');assert.equal(google.searchParams.get('redirect_uri'),origin+'/auth/google/callback');assert.equal(google.searchParams.get('code_challenge_method'),'S256');
  const api=await mf.dispatchFetch(origin+'/api/wardrobes');assert.equal(api.status,401);
  const mcp=await mf.dispatchFetch(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json','accept':'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});
  assert.equal(mcp.status,401);assert.match(mcp.headers.get('www-authenticate'),/Bearer/i);
  const discovery=await mf.dispatchFetch(origin+'/.well-known/oauth-authorization-server');assert.equal(discovery.status,200);const meta=await discovery.json();assert.ok(meta.registration_endpoint);assert.match(meta.code_challenge_methods_supported.join(' '),/S256/);
  // Synthetic signed-in identity: exercise actual DCR, consent, PKCE exchange and authenticated MCP transport.
  const session='a'.repeat(64);
  await db.prepare("INSERT INTO users(id,google_sub,email,display_name) VALUES('a','sub-a','a@example.test','A')").run();
  await db.prepare("INSERT INTO wardrobes(id,owner_id,name) VALUES('wa','a','Test wardrobe')").run();
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?)").bind(await hash(session),'a',Math.floor(Date.now()/1000)+600).run();
  const reg=await mf.dispatchFetch(meta.registration_endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'Synthetic client',redirect_uris:['https://client.example.test/callback'],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
  assert.equal(reg.status,201);const client=await reg.json();
  const verifier='b'.repeat(64), redirectUri='https://client.example.test/callback';
  const authURL=new URL(meta.authorization_endpoint);authURL.search=new URLSearchParams({client_id:client.client_id,redirect_uri:redirectUri,response_type:'code',state:'synthetic-state',scope:'mcp:read mcp:write offline_access',code_challenge:await pkce(verifier),code_challenge_method:'S256',resource:origin+'/mcp'}).toString();
  const baseCookie='__Host-wardrobe_session='+session;
  const consent=await mf.dispatchFetch(authURL,{headers:{cookie:baseCookie}});assert.equal(consent.status,200);
  const consentCsp=consent.headers.get('content-security-policy');
  assert.match(consentCsp,/default-src 'none'/);assert.match(consentCsp,/form-action 'self' https:\/\/client\.example\.test;/);
  const signedIn=await mf.dispatchFetch(origin+'/',{headers:{cookie:baseCookie}});assert.equal(signedIn.status,200);assert.match(signedIn.headers.get('content-security-policy'),/form-action 'self';/);
  const form=await consent.text();const handle=form.match(/name="handle" value="([^"]+)"/)?.[1];assert.ok(handle);
  const consentCookies=consent.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const approval=await mf.dispatchFetch(meta.authorization_endpoint,{method:'POST',headers:{cookie:baseCookie+'; '+consentCookies,origin,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({handle,choice:'write'}).toString(),redirect:'manual'});
  assert.equal(approval.status,303);const code=new URL(approval.headers.get('location')).searchParams.get('code');assert.ok(code);
  const exchange=await mf.dispatchFetch(meta.token_endpoint,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,code,code_verifier:verifier,redirect_uri:redirectUri,resource:origin+'/mcp'}).toString()});
  assert.equal(exchange.status,200);const access=(await exchange.json()).access_token;assert.ok(access);
  const call=await mf.dispatchFetch(origin+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+access,'content-type':'application/json','accept':'application/json, text/event-stream','mcp-protocol-version':'2025-03-26'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'add_item',arguments:{wardrobe_id:'wa',request_id:'test',name:'Synthetic shirt',category:'Top'}}})});
  assert.equal(call.status,200);const raw=await call.text();assert.match(raw,/Synthetic shirt/);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM items").first()).n,1);
  const other=await mf.dispatchFetch('https://other.example.test/health');assert.equal(other.status,503);
 }finally{await mf.dispose();}
});
