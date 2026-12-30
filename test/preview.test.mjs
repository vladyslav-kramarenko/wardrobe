import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join,delimiter} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('../scripts/preview.mjs',import.meta.url));
test('DEV preview fails closed without secrets and removes the temporary secret file',()=>{
  const dir=mkdtempSync(join(tmpdir(),'wardrobe-preview-test-'));
  try {
    writeFileSync(join(dir,'wrangler.jsonc'),JSON.stringify({previews:{d1_databases:[{}],kv_namespaces:[{}]}}));
    const env={...process.env,WARDROBE_DEV_D1_ID:'00000000-0000-0000-0000-000000000000',WARDROBE_DEV_KV_ID:'0'.repeat(32),PATH:dir+delimiter+process.env.PATH};
    const secrets={GOOGLE_CLIENT_ID:'test-id',GOOGLE_CLIENT_SECRET:'synthetic-secret',DEV_ALLOWED_EMAILS:'a@example.test'};
    for(const name of Object.keys(secrets)) delete env[name];
    const missing=spawnSync(process.execPath,[script],{cwd:dir,env,encoding:'utf8'});
    assert.equal(missing.status,1);
    assert.match(missing.stderr,/Missing DEV build secrets/);
    assert.ok(!existsSync(join(dir,'wrangler.local.jsonc')));
    // Stub the CLI; never perform a remote deployment.
    const stub=`#!/usr/bin/env node
const fs=require('node:fs'), assert=require('node:assert/strict');
const args=process.argv.slice(2);
if(args[1]==='d1'){
 assert.deepEqual(args.slice(0,7),['wrangler','d1','execute','DB','--remote','--yes','--file']);
 assert.ok(args[7].endsWith('migrations/0002_ai_scan_attempts.sql'));
 assert.equal(args[8],'--config');
 const cfg=JSON.parse(fs.readFileSync(args[9],'utf8'));
 assert.deepEqual(cfg.d1_databases,[{binding:'DB',database_name:'wardrobe-dev-db',database_id:'00000000-0000-0000-0000-000000000000'}]);
 assert.equal(fs.statSync(args[9]).mode & 0o777,0o600);
 fs.writeFileSync('migration-file-path',args[9]);
 process.exit(0);
}
assert.deepEqual(args.slice(0,6),['wrangler','preview','--name','dev','--config','wrangler.local.jsonc']);
assert.equal(args[6],'--secrets-file');
const file=args[7];
assert.equal(fs.statSync(file).mode & 0o777,0o600);
assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),${JSON.stringify(secrets)});
fs.writeFileSync('file-path',file);
`;
    writeFileSync(join(dir,'npx'),stub,{mode:0o700});
    const ok=spawnSync(process.execPath,[script],{cwd:dir,env:{...env,...secrets},encoding:'utf8'});
    assert.equal(ok.status,0,ok.stderr);
    assert.ok(!existsSync(readFileSync(join(dir,'file-path'),'utf8')));
    assert.ok(!existsSync(readFileSync(join(dir,'migration-file-path'),'utf8')));
    assert.ok(!readFileSync(join(dir,'wrangler.local.jsonc'),'utf8').includes('synthetic-secret'));
    assert.ok(!(ok.stdout+ok.stderr).includes('synthetic-secret'));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
