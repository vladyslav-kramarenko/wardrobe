import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const d1=process.env.WARDROBE_DEV_D1_ID,kv=process.env.WARDROBE_DEV_KV_ID;
if(!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(d1||'')||!/^[a-f0-9]{32}$/i.test(kv||'')){
  console.error('Provide DEV-only WARDROBE_DEV_D1_ID and WARDROBE_DEV_KV_ID in your build environment.'); process.exit(1);
}
const config=JSON.parse(readFileSync('wrangler.jsonc','utf8'));
config.previews.d1_databases[0].database_id=d1;
config.previews.kv_namespaces[0].id=kv;
writeFileSync('wrangler.local.jsonc',JSON.stringify(config,null,2));
const child=spawnSync('npx',['wrangler','preview','--name','dev','--config','wrangler.local.jsonc'],{stdio:'inherit'});
process.exit(child.status??1);
