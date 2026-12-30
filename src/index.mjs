import {OAuthProvider,insufficientScope} from '@cloudflare/workers-oauth-provider';
import {env as workerEnv} from 'cloudflare:workers';
import {AppError,WardrobeStore} from './store.mjs';
import {configured,sessionUser,startGoogle,finishGoogle,logout} from './auth.mjs';
import {escapeHtml as e,page,redirect,randomToken,sameOrigin,secureHeaders,oauthFormHeaders} from './security.mjs';
import {makeMcpHandler} from './mcp.mjs';
import {landing,catalogView,newItemView,itemView,manageView,connectView} from './views.mjs';
import {limitedForm,limitedBody,photoIds,uploadPhoto,getPhoto,MAX_PHOTO,validatePhoto,mediaKey} from './media.mjs';

import {cloudflareRecognizer,recognizePhoto,MAX_SCAN} from './recognition.mjs';
import {recognitionClient} from './recognition-client.mjs';

const webActor=u=>({userId:u.id,scopes:['mcp:read','mcp:write']});
function withHeaders(response,extra) {
  const headers=new Headers(response.headers);
  for(const [name,v] of extra) {
    if(name.toLowerCase()==='content-security-policy')headers.append(name,v);
    else if(name.toLowerCase()!=='set-cookie')headers.set(name,v);
  }
  for(const c of extra.getSetCookie())headers.append('Set-Cookie',c);
  return new Response(response.body,{status:response.status,headers});
}
function json(value,status=200){return Response.json(value,{status,headers:secureHeaders()});}
async function requireUser(request,env) {
  const user=await sessionUser(request,env);
  if(!user)throw new AppError(401,'Sign in required');
  return user;
}
const authRouter={
 async fetch(request,env){
  const url=new URL(request.url), path=url.pathname;
  try {
   if(path==='/health' && request.method==='GET'){
     const aiBinding=typeof env.AI?.run==='function';let aiQuotaReady=false;
     if(aiBinding&&configured(env)){try{await env.DB.prepare('SELECT 1 FROM ai_scan_attempts LIMIT 1').first();aiQuotaReady=true;}catch{}}
     return json({service:'wardrobe',mode:env.RUNTIME_MODE||'disabled',configured:configured(env),ai:{binding:aiBinding,quotaReady:aiQuotaReady}});
   }
   if(!configured(env))return page('Wardrobe preview','<h1>Wardrobe</h1><p>The private preview is not configured yet.</p>',503);
   if(url.origin!==env.APP_ORIGIN)throw new AppError(400,'Use the canonical preview URL');
   if(path==='/auth/google/callback'&&request.method==='GET')return await finishGoogle(request,env);
   if(path==='/auth/login'&&request.method==='POST'){sameOrigin(request,env.APP_ORIGIN);return await startGoogle(request,env,'/');}
   if(path==='/auth/logout'&&request.method==='POST'){sameOrigin(request,env.APP_ORIGIN);return await logout(request,env);}
   if(path==='/authorize'){
    const helper=env.OAUTH_PROVIDER;
    if(request.method==='GET'){
     const parsed=await helper.parseAuthRequest(request);
     const user=await sessionUser(request,env);
     if(!user)return await startGoogle(request,env,url.pathname+url.search);
     const detail=await helper.describeConsent(parsed),tx=await helper.beginConsent(parsed);
     return withHeaders(page('Connect an AI assistant','<h1>Connect your wardrobe</h1><section><p>Signed in as <strong>'+e(user.display_name)+'</strong></p><p>Client: '+e(detail.clientName)+' (name may be unverified)</p><p>Destination: '+e(detail.redirectHost)+'</p>'+(detail.clientDomain?'<p>Verified client domain: '+e(detail.clientDomain)+'</p>':'')+(detail.redirectIsLoopback?'<p>Warning: a local process may receive this authorization.</p>':'')+'<p>Read access reveals items in wardrobes you can access. Write access lets this client add items to wardrobes you can edit. Authorization may be refreshed for up to seven days.</p><form method="post" action="/authorize"><input type="hidden" name="handle" value="'+e(tx.handle)+'"><button name="choice" value="read">Allow read only</button><button name="choice" value="write">Allow read and add items</button><button name="choice" value="deny">Deny</button></form></section>',200,oauthFormHeaders(detail.redirectUri)),tx.headers);
    }
    if(request.method==='POST'){
     sameOrigin(request,env.APP_ORIGIN);
     const user=await requireUser(request,env), form=await request.formData(), handle=form.get('handle'),choice=form.get('choice');
     if(typeof handle!=='string'||!['read','write','deny'].includes(choice))throw new AppError(400,'Invalid consent');
     if(choice==='deny'){const deny=await helper.denyConsent(request,handle);return withHeaders(redirect(deny.redirectTo),deny.headers);}
     const scope=choice==='write'?['mcp:read','mcp:write','offline_access']:['mcp:read','offline_access'];
     const approved=await helper.approveConsent(request,handle,{scope});
     const result=await helper.completeAuthorization({request:approved.request,userId:user.id,metadata:{},scope,props:{userId:user.id}});
     return withHeaders(redirect(result.redirectTo),approved.headers);
    }
   }
   const store=new WardrobeStore(env.DB);
   if(path==='/assets/recognition.js'&&request.method==='GET'){
     return new Response(recognitionClient,{headers:secureHeaders({'Content-Type':'text/javascript; charset=utf-8'})});
   }
   if(path==='/api/items/recognize'&&request.method==='POST'){
     sameOrigin(request,env.APP_ORIGIN);const actor=webActor(await requireUser(request,env));
     const form=await limitedForm(request,MAX_SCAN+32000),wid=form.get('wardrobe_id');
     await store.wardrobe(actor,wid,'write');
     if(!env.AI||typeof env.AI.run!=='function')throw new AppError(503,'AI recognition is not available yet. Enter details manually.');
     return json(await recognizePhoto({db:env.DB,actor,wardrobeId:wid,file:form.get('photo'),provider:cloudflareRecognizer(env.AI)}));
   }

   if(path==='/api/wardrobes'&&request.method==='GET')return json(await store.lists(webActor(await requireUser(request,env))));
   if(path==='/api/items'&&request.method==='GET')return json(await store.listItems(webActor(await requireUser(request,env)),url.searchParams.get('wardrobe_id'),url.searchParams.get('q')||'',Number(url.searchParams.get('limit')||50),Number(url.searchParams.get('offset')||0)));
   if(path==='/api/items'&&request.method==='POST'){
     sameOrigin(request,env.APP_ORIGIN);const actor=webActor(await requireUser(request,env));
     let a;try{a=JSON.parse(new TextDecoder().decode(await limitedBody(request,16000)));}catch(error){if(error instanceof AppError)throw error;throw new AppError(400,'Invalid JSON');}
     const result=await store.add(actor,a?.wardrobe_id,a,a?.request_id);return json(result,result.created?201:200);
   }
   const goWardrobe=(id,more={})=>redirect('/?'+new URLSearchParams({wardrobe:id,...more}));
   const goItem=(i)=>redirect('/item?'+new URLSearchParams({wardrobe:i.wardrobe_id,item:i.id}));
   const goManage=(id,notice)=>redirect('/wardrobes/manage?'+new URLSearchParams({wardrobe:id,notice}));
   if(request.method==='POST'&&['/items/add','/items/update','/items/status','/wardrobes/create','/wardrobes/rename','/wardrobes/grant','/wardrobes/revoke','/media/upload'].includes(path)){
     sameOrigin(request,env.APP_ORIGIN);const actor=webActor(await requireUser(request,env));
     const form=await limitedForm(request,['/media/upload','/items/add'].includes(path)?MAX_PHOTO+32000:16000),a=Object.fromEntries(form);
     if(path==='/items/add'){
       await store.wardrobe(actor,a.wardrobe_id,'write');
       const photo=a.photo?.size?await validatePhoto(a.photo):null;
       if(photo&&!env.MEDIA)throw new AppError(503,'Photo storage unavailable');
       const result=await store.add(actor,a.wardrobe_id,a,a.request_id);
       if(photo&&result.created){
         try{await store.getItem(actor,result.item.wardrobe_id,result.item.id,'write');await env.MEDIA.put(mediaKey(result.item),photo.bytes,{httpMetadata:{contentType:photo.type}});}
         catch{return page('Item saved','<h1>Item saved, photo not uploaded</h1><p>'+e(result.item.name)+'</p><p><a href="/item?'+e(new URLSearchParams({wardrobe:result.item.wardrobe_id,item:result.item.id}).toString())+'">Open item to upload photo</a></p>');}
       }
       return goItem(result.item);
     }
     if(path==='/items/update')return goItem(await store.updateItem(actor,a.wardrobe_id,a.item_id,a));
     if(path==='/items/status'){const i=await store.setStatus(actor,a.wardrobe_id,a.item_id,a.status);return goWardrobe(i.wardrobe_id,{status:i.status});}
     if(path==='/wardrobes/create')return goWardrobe((await store.createWardrobe(actor,a.name,a.request_id)).id);
     if(path==='/wardrobes/rename'){const w=await store.renameWardrobe(actor,a.wardrobe_id,a.name);return goManage(w.id,'Name updated.');}
     if(path==='/wardrobes/grant'){await store.grant(actor,a.wardrobe_id,a.email,a.role);return goManage(a.wardrobe_id,'Access updated.');}
     if(path==='/wardrobes/revoke'){await store.revoke(actor,a.wardrobe_id,a.user_id);return goManage(a.wardrobe_id,'Access revoked.');}
     if(path==='/media/upload'){const i=await store.getItem(actor,a.wardrobe_id,a.item_id,'write');await uploadPhoto(env.MEDIA,i,a.photo);return goItem(i);}
   }
   if(request.method==='GET'&&['/item','/items/new','/wardrobes/manage','/media/photo','/connect'].includes(path)){
     const actor=webActor(await requireUser(request,env)),wid=url.searchParams.get('wardrobe'),iid=url.searchParams.get('item');
     if(path==='/connect')return connectView(env.APP_ORIGIN);
     if(path==='/items/new')return newItemView(await store.wardrobe(actor,wid,'write'),!!env.AI);
     if(path==='/wardrobes/manage'){const w=await store.wardrobe(actor,wid,'owner');return manageView(w,await store.listGrants(actor,wid),['Name updated.','Access updated.','Access revoked.'].includes(url.searchParams.get('notice'))?url.searchParams.get('notice'):'');}
     const i=await store.getItem(actor,wid,iid);
     if(path==='/media/photo')return await getPhoto(env.MEDIA,i);
     const w=await store.wardrobe(actor,wid);return itemView(w,i,(await photoIds(env.MEDIA,[i])).has(i.id),url.searchParams.get('edit')==='1');
   }
   if(path==='/'&&request.method==='GET'){
     const user=await sessionUser(request,env);
     if(!user)return landing();
     const actor=webActor(user),wardrobes=await store.lists(actor),selected=url.searchParams.get('wardrobe')||wardrobes[0]?.id;
     if(!selected)return page('Wardrobe','<h1>No wardrobe found</h1><p>Please sign out and sign in again.</p>');
     const c=await store.catalog(actor,selected,{query:url.searchParams.get('q'),category:url.searchParams.get('category'),status:url.searchParams.get('status'),sort:url.searchParams.get('sort'),page:url.searchParams.get('page')});
     return catalogView(user,wardrobes,c,url.searchParams.get('view')==='rail'?'rail':'grid',await photoIds(env.MEDIA,c.items),env.APP_ORIGIN);
   }
   return json({error:'Not found'},404);
  }catch(error){const status=error instanceof AppError?error.status:500;const message=error instanceof AppError?error.message:'Request could not be completed';return (path.startsWith('/api/')||path==='/media/photo')?json({error:message},status):page('Wardrobe', '<h1>'+e(message)+'</h1><p><a href="/">Return home</a></p>',status);}
 }
};
const provider=new OAuthProvider({
 apiRoute:'/mcp', authorizeEndpoint:'/authorize', tokenEndpoint:'/oauth/token',
 clientRegistrationEndpoint:'/oauth/register', defaultHandler:authRouter,
 scopesSupported:['mcp:read','mcp:write','offline_access'], requiredScopes:['mcp:read'],
 accessTokenTTL:900,refreshTokenTTL:86400*7,
 resourceMetadata:{resource:workerEnv.APP_ORIGIN+'/mcp',authorization_servers:[workerEnv.APP_ORIGIN]},
 apiHandler:{async fetch(request,env,ctx){
  if(!configured(env))return json({error:'Preview not configured'},503);
  if(new URL(request.url).origin!==env.APP_ORIGIN)return json({error:'Use the canonical preview URL'},400);
  const scope=ctx.auth?.scope;
  if(!Array.isArray(scope)||!scope.includes('mcp:read'))return insufficientScope(ctx.auth,['mcp:read']);
  const userId=ctx.props?.userId;
  if(typeof userId!=='string')return json({error:'Unauthorized'},401);
  const user=await env.DB.prepare('SELECT email FROM users WHERE id=?').bind(userId).first();
  if(!user||!env.DEV_ALLOWED_EMAILS.split(',').map(x=>x.trim().toLowerCase()).includes(user.email.toLowerCase()))return json({error:'Access denied'},403);
  return makeMcpHandler(env.DB,{userId,scopes:scope}).fetch(request);
 }}
});
export default {fetch(request,env,ctx){
 // Never allow an accidentally deployed production build or alternate host to access preview resources.
 if(env.RUNTIME_MODE!=='preview'||new URL(request.url).origin!==env.APP_ORIGIN)
   return json({error:'Wardrobe is not enabled on this host'},503);
 return provider.fetch(request,env,ctx);
}};
