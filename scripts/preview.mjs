import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const d1=process.env.WARDROBE_DEV_D1_ID,kv=process.env.WARDROBE_DEV_KV_ID;
if(!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(d1||'')||!/^[a-f0-9]{32}$/i.test(kv||'')){
  console.error('Provide DEV-only WARDROBE_DEV_D1_ID and WARDROBE_DEV_KV_ID in your build environment.'); process.exit(1);
}
// A fresh Worker Preview deployment may replace the previous runtime bindings.
// Fail before deploy rather than publish a Preview with missing OAuth settings.
const required=['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','DEV_ALLOWED_EMAILS'];
const missing=required.filter(name=>!process.env[name]?.trim());
if(missing.length){
  console.error('Missing DEV build secrets: '+missing.join(', '));process.exit(1);
}
const config=JSON.parse(readFileSync('wrangler.jsonc','utf8'));
config.previews.d1_databases[0].database_id=d1;
config.previews.kv_namespaces[0].id=kv;
writeFileSync('wrangler.local.jsonc',JSON.stringify(config,null,2));
const secretDir=mkdtempSync(join(tmpdir(),'wardrobe-preview-'));
let status=1;
try {
  const file=join(secretDir,'secrets.json');
  writeFileSync(file,JSON.stringify(Object.fromEntries(required.map(name=>[name,process.env[name]]))),{mode:0o600,flag:'wx'});
  // Explicit, idempotent AI-only migration using the same DEV D1 binding as the preview.
  // Do not attempt prod migrations or broaden this build token's privileges.
  const migrationConfig=join(secretDir,'dev-d1.json');
  writeFileSync(migrationConfig,JSON.stringify({name:'wardrobe-dev-migration',compatibility_date:config.compatibility_date||'2026-12-30',d1_databases:[{binding:'DB',database_name:'wardrobe-dev-db',database_id:d1}]}),{mode:0o600,flag:'wx'});
  const migration=spawnSync('npx',['wrangler','d1','execute','DB','--remote','--yes','--file',resolve('migrations/0002_ai_scan_attempts.sql'),'--config',migrationConfig],{stdio:'ignore'});
  if(migration.status!==0)console.warn('DEV AI quota migration could not run with the build token. AI will fail closed until the DEV migration is applied; manual catalog remains available.');
  else console.log('DEV AI quota migration applied.');
  const child=spawnSync('npx',['wrangler','preview','--name','dev','--config','wrangler.local.jsonc','--secrets-file',file],{stdio:'inherit'});
  status=child.status??1;
}finally{
  rmSync(secretDir,{recursive:true,force:true});
}
process.exit(status);
