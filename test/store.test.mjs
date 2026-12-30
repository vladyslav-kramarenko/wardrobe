import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {WardrobeStore,normalizeItem} from '../src/store.mjs';
import {safeReturn,hash,pkce,sameOrigin} from '../src/security.mjs';
import {makeMcpHandler} from '../src/mcp.mjs';
function fixture(){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql',import.meta.url),'utf8'));
 const db={prepare(sql){return {bind(...args){const st=sqlite.prepare(sql);return {first:async()=>st.get(...args)||null,all:async()=>({results:st.all(...args)}),run:async()=>st.run(...args)};}}},async batch(stmts){sqlite.exec('BEGIN');try{for(const s of stmts)await s.run();sqlite.exec('COMMIT');}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 const store=new WardrobeStore(db);
 sqlite.exec("INSERT INTO users(id,google_sub,email,display_name) VALUES('a','sub-a','a@example.test','A'),('b','sub-b','b@example.test','B'),('c','sub-c','c@example.test','C'); INSERT INTO wardrobes(id,owner_id,name) VALUES('wa','a','A wardrobe'),('wb','b','B wardrobe');");
 const a={userId:'a',scopes:['mcp:read','mcp:write']},b={userId:'b',scopes:['mcp:read','mcp:write']},c={userId:'c',scopes:['mcp:read','mcp:write']};
 return {sqlite,db,store,a,b,c};
}
const demo={name:'Test shirt',category:'Top',color:'Blue'};
test('owner isolation; direct cross-tenant read and write fail',async()=>{
 const {store,a,b}=fixture();assert.deepEqual((await store.lists(a)).map(w=>w.id),['wa']);
 await store.add(a,'wa',demo,'once');
 await assert.rejects(store.listItems(b,'wa'),{status:404});await assert.rejects(store.add(b,'wa',demo,'bad'),{status:404});
 assert.equal((await store.listItems(a,'wa','blue')).length,1);assert.equal((await store.listItems(b,'wb')).length,0);
});
test('viewer reads, editor writes; grants removed take effect',async()=>{
 const {sqlite,store,a,b,c}=fixture();await store.add(a,'wa',demo,'once');
 sqlite.exec("INSERT INTO wardrobe_grants VALUES('wa','b','viewer'),('wa','c','editor')");
 assert.equal((await store.listItems(b,'wa')).length,1);await assert.rejects(store.add(b,'wa',demo,'bad'),{status:404});
 assert.equal((await store.add(c,'wa',demo,'ok')).created,true);
 sqlite.exec("DELETE FROM wardrobe_grants WHERE user_id='c'");await assert.rejects(store.add(c,'wa',demo,'blocked'),{status:404});
});
test('same request is idempotent; different payload conflicts; audit only once',async()=>{
 const {sqlite,store,a}=fixture();const first=await store.add(a,'wa',demo,'retry'),second=await store.add(a,'wa',demo,'retry');
 assert.equal(first.item.id,second.item.id);assert.equal(second.created,false);
 assert.equal(sqlite.prepare('SELECT count(*) AS n FROM audit_events').get().n,1);
 await assert.rejects(store.add(a,'wa',{...demo,name:'Other'},'retry'),{status:409});
});
test('read scope cannot mutate; invalid payloads and limits rejected',async()=>{
 const {store,a}=fixture();await assert.rejects(store.add({...a,scopes:['mcp:read']},'wa',demo,'bad'),{status:403});
 await assert.rejects(store.listItems({},'wa'),{status:401});await assert.rejects(store.listItems(a,'wa','',101),{status:400});
 assert.throws(()=>normalizeItem({name:' ',category:'Top'}),{status:400});
});
test('Google identity is keyed by subject, not email; personal wardrobe provision is idempotent',async()=>{
 const {store,sqlite}=fixture();const profile={sub:'new',email:'new@example.test',email_verified:true,name:'New'};
 const u=await store.upsertIdentity(profile),v=await store.upsertIdentity({...profile,email:'changed@example.test'});
 assert.equal(u.id,v.id);
 assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wardrobes WHERE owner_id=?').get(u.id).n,1);
 await assert.rejects(store.upsertIdentity({...profile,email_verified:false}),{status:403});
});
test('return path, CSRF and PKCE security primitives',async()=>{
 const origin='https://example.test';
 assert.equal(safeReturn('//evil.test',origin),'/');assert.equal(safeReturn('/\\evil.test',origin),'/');
 assert.equal(safeReturn('/authorize?client_id=x',origin),'/authorize?client_id=x');
 assert.throws(()=>sameOrigin(new Request(origin,{method:'POST',headers:{origin:'https://evil.test'}}),origin),{status:403});
 assert.equal((await hash('x')).length,64);assert.equal((await pkce('x')).length,43);
});
async function rpc(handler,method,params,id=1){
 const r=await handler.fetch(new Request('https://example.test/mcp',{method:'POST',headers:{'content-type':'application/json','accept':'application/json, text/event-stream','mcp-protocol-version':'2025-03-26'},body:JSON.stringify({jsonrpc:'2.0',id,method,params})}));
 assert.equal(r.status,200);const raw=await r.text();return JSON.parse(r.headers.get('content-type').includes('text/event-stream')?raw.split('\n').find(l=>l.startsWith('data: ')).slice(6):raw);
}
test('SDK MCP tools: list, write, search, permission failure and read-only tool exposure',async()=>{
 const {db,a,b}=fixture();const h=makeMcpHandler(db,a);
 const list=await rpc(h,'tools/list',{});assert.ok(list.result.tools.some(t=>t.name==='add_item'));
 const added=await rpc(h,'tools/call',{name:'add_item',arguments:{wardrobe_id:'wa',request_id:'mcp1',...demo}});
 assert.equal(JSON.parse(added.result.content[0].text).created,true);
 const search=await rpc(h,'tools/call',{name:'search_items',arguments:{wardrobe_id:'wa',query:'shirt'}});
 assert.equal(JSON.parse(search.result.content[0].text).length,1);
 const ro=makeMcpHandler(db,{...b,scopes:['mcp:read']});
 assert.ok(!(await rpc(ro,'tools/list',{})).result.tools.some(t=>t.name==='add_item'));
 const denied=await rpc(ro,'tools/call',{name:'list_items',arguments:{wardrobe_id:'wa'}});
 assert.equal(denied.result.isError,true);
});
test('catalog filters, archive, restore, audit and permission checks',async()=>{
 const {store,sqlite,a,b,c}=fixture();
 const {item}=await store.add(a,'wa',{...demo,notes:'summer layer',size:'M'},'catalog');
 await store.add(a,'wa',{name:'Boots',category:'Shoes',brand:'Example'},'boots');
 assert.equal((await store.catalog(a,'wa',{query:'summer',category:'Top'})).total,1);
 assert.equal((await store.catalog(a,'wa',{query:'M',category:'Shoes'})).total,1);
 await assert.rejects(store.getItem(b,'wa',item.id),{status:404});
 await assert.rejects(store.updateItem(b,'wa',item.id,demo),{status:404});
 sqlite.exec("INSERT INTO wardrobe_grants VALUES('wa','b','viewer'),('wa','c','editor')");
 await assert.rejects(store.setStatus(b,'wa',item.id,'archived'),{status:404});
 const edited=await store.updateItem(c,'wa',item.id,{...demo,name:'Updated shirt'});
 assert.equal(edited.name,'Updated shirt');
 await store.updateItem(c,'wa',item.id,{...demo,name:'Updated shirt'});
 await store.setStatus(c,'wa',item.id,'archived');
 await store.setStatus(c,'wa',item.id,'archived');
 assert.equal((await store.catalog(b,'wa',{status:'archived'})).total,1);
 assert.equal((await store.listItems(b,'wa')).length,1);
 await store.setStatus(a,'wa',item.id,'active');
 assert.equal((await store.catalog(a,'wa')).total,2);
 assert.deepEqual(sqlite.prepare("SELECT action FROM audit_events WHERE item_id=? ORDER BY id").all(item.id).map(x=>x.action),['item.created','item.updated','item.archived','item.restored']);
});
test('owner creates and renames wardrobes; grants target an unambiguous existing account',async()=>{
 const {store,a,b,c}=fixture(),requestId='d'.repeat(64);
 const w=await store.createWardrobe(a,'Travel',requestId);
 assert.equal((await store.createWardrobe(a,'Travel',requestId)).id,w.id);
 await assert.rejects(store.createWardrobe(b,'Travel',requestId),{status:404});
 await assert.rejects(store.grant(b,w.id,'c@example.test','editor'),{status:404});
 await assert.rejects(store.grant(a,w.id,'missing@example.test','viewer'),{status:400});
 await store.grant(a,w.id,'B@EXAMPLE.TEST','viewer');
 assert.equal((await store.wardrobe(b,w.id)).role,'viewer');
 await assert.rejects(store.renameWardrobe(b,w.id,'Hijacked'),{status:404});
 await store.grant(a,w.id,'b@example.test','editor');
 assert.equal((await store.wardrobe(b,w.id)).role,'editor');
 assert.equal((await store.listGrants(a,w.id)).length,1);
 await store.revoke(a,w.id,b.userId);
 await assert.rejects(store.wardrobe(b,w.id),{status:404});
 assert.equal((await store.renameWardrobe(a,w.id,'Travel gear')).name,'Travel gear');
});
