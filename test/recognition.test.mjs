import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {cloudflareRecognizer,MODEL,parseSuggestion,reserveScan,recognizePhoto,scanImage,DAILY_GLOBAL,DAILY_USER} from '../src/recognition.mjs';
import {newItemView} from '../src/views.mjs';
import {recognitionClient} from '../src/recognition-client.mjs';
const draft={name:'Blue shirt',category:'Shirts',color:'Blue',brand:null,size:null,notes:'Button front'};
const result=(value=draft)=>({choices:[{message:{content:JSON.stringify(value)},finish_reason:'stop'}],usage:{prompt_tokens:1150,completion_tokens:50}});
function fixture(){
 const sqlite=new DatabaseSync(':memory:');
 for(const path of ['0001_initial.sql','0002_ai_scan_attempts.sql'])sqlite.exec(readFileSync(new URL('../migrations/'+path,import.meta.url),'utf8'));
 sqlite.exec("INSERT INTO users(id,google_sub,email,display_name) VALUES('a','a','a@example.test','A'),('b','b','b@example.test','B'),('c','c','c@example.test','C'),('d','d','d@example.test','D'); INSERT INTO wardrobes(id,owner_id,name) VALUES('wa','a','A wardrobe'),('wb','b','B wardrobe'); INSERT INTO wardrobe_grants VALUES('wa','b','viewer'),('wa','c','editor'),('wa','d','editor');");
 const db={prepare(sql){return {bind(...args){const st=sqlite.prepare(sql);return {run:async()=>({meta:{changes:Number(st.run(...args).changes)}})};}}}};
 return {sqlite,db};
}
// A synthetic 12x12 JPEG, no real clothing or metadata.
const jpeg='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAMAAwDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDhqKKK9k8g/9k=';
const photo=()=>new File([Buffer.from(jpeg,'base64')],'test.jpg',{type:'image/jpeg'});
test('Gemma request is bounded, sends no identifiers and parses only allowed fields',async()=>{
 const image=await scanImage(photo());
 const provider=cloudflareRecognizer({async run(model,params){
   assert.equal(model,MODEL);assert.equal(params.max_completion_tokens,320);assert.equal(params.chat_template_kwargs.enable_thinking,false);
   assert.equal(params.messages[0].content[1].image_url.url,'data:image/jpeg;base64,'+jpeg);
   assert.match(params.messages[0].content[0].text,/Never guess brand/);
   return result();
 }});
 assert.deepEqual((await provider.recognize(image)).suggestion,draft);
 assert.throws(()=>parseSuggestion(result({...draft,category:'Fake'})),{status:502});
 assert.throws(()=>parseSuggestion(result({...draft,extra:'bad'})),{status:502});
 assert.throws(()=>parseSuggestion(result({...draft,brand:123})),{status:502});
 assert.throws(()=>parseSuggestion(result({...draft,name:null})),{status:422});
 assert.throws(()=>parseSuggestion({choices:[{message:{content:'nonsense'}}]}),{status:502});
 assert.throws(()=>parseSuggestion({choices:[{message:{content:JSON.stringify(draft)},finish_reason:'length'}]}),{status:502});
});
test('invalid and oversize JPEGs fail before inference',async()=>{
 await assert.rejects(scanImage(new File([Buffer.alloc(100)],'x.jpg',{type:'image/jpeg'})),{status:400});
 const bytes=Buffer.from(jpeg,'base64');const p=bytes.indexOf(Buffer.from([255,192]));bytes[p+7]=6;bytes[p+8]=0;
 await assert.rejects(scanImage(new File([bytes],'x.jpg',{type:'image/jpeg'})),{status:400});
 await assert.rejects(scanImage(new File([Buffer.from(jpeg,'base64')],'x.png',{type:'image/png'})),{status:400});
});
test('atomic quota is per actor and UTC day, includes failed attempts, rejects viewers',async()=>{
 const {sqlite,db}=fixture(),day='2026-12-30';
 await assert.rejects(reserveScan(db,{userId:'b'},'wa',day),{status:429});
 const attempts=await Promise.allSettled(Array.from({length:DAILY_USER+5},()=>reserveScan(db,{userId:'a'},'wa',day)));
 assert.equal(attempts.filter(a=>a.status==='fulfilled').length,DAILY_USER);
 sqlite.exec("UPDATE ai_scan_attempts SET status='failed'");
 for(const actor of ['c','d'])for(let i=0;i<DAILY_USER;i++)await reserveScan(db,{userId:actor},'wa',day);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM ai_scan_attempts').get().n,DAILY_GLOBAL);
 await assert.rejects(reserveScan(db,{userId:'b'},'wb',day),{status:429});
 await reserveScan(db,{userId:'a'},'wa','2026-12-31');
 assert.equal(sqlite.prepare('SELECT count(*) n FROM ai_scan_attempts').get().n,DAILY_GLOBAL+1);
});
test('recognition is draft-only, persists usage but no photo, and fails closed when DB is missing',async()=>{
 const {sqlite,db}=fixture();let calls=0;
 const provider=cloudflareRecognizer({run:async()=>{calls++;return result();}});
 const args={db,actor:{userId:'a'},wardrobeId:'wa',file:photo(),provider};
 assert.deepEqual((await recognizePhoto(args)).suggestion,draft);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM items').get().n,0);
 assert.deepEqual({...sqlite.prepare('SELECT status,input_tokens,output_tokens FROM ai_scan_attempts').get()},{status:'success',input_tokens:1150,output_tokens:50});
 await assert.rejects(recognizePhoto({...args,provider:cloudflareRecognizer({run:async()=>{throw new Error('quota');}})}),{status:503});
 assert.equal(sqlite.prepare("SELECT count(*) n FROM ai_scan_attempts WHERE status='failed'").get().n,1);
 await assert.rejects(recognizePhoto({...args,actor:{userId:'b'}}),{status:429});
 sqlite.exec('DROP TABLE ai_scan_attempts');
 await assert.rejects(recognizePhoto(args),{status:503});assert.equal(calls,1);
});
test('AI form uses scoped CSP and manual fallback without external scripts',async()=>{
 const enabled=newItemView({id:'wa'},true), html=await enabled.text();
 assert.match(html,/Recognize clothing with AI/);assert.match(html,/multipart\/form-data/);assert.match(html,/src="\/assets\/recognition.js"/);
 assert.match(enabled.headers.get('content-security-policy'),/script-src 'self'; connect-src 'self'/);
 assert.ok(!enabled.headers.get('content-security-policy').includes("script-src 'unsafe-inline'"));
 const manual=newItemView({id:'wa'},false);assert.doesNotMatch(await manual.text(),/recognition.js/);
 assert.doesNotThrow(()=>new Function(recognitionClient));
});
