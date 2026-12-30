import {OAuthProvider,insufficientScope} from '@cloudflare/workers-oauth-provider';
import {env as workerEnv} from 'cloudflare:workers';
import {AppError,WardrobeStore} from './store.mjs';
import {configured,sessionUser,startGoogle,finishGoogle,logout} from './auth.mjs';
import {escapeHtml as e,page,redirect,randomToken,sameOrigin,secureHeaders,oauthFormHeaders} from './security.mjs';
import {makeMcpHandler} from './mcp.mjs';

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
   if(path==='/health' && request.method==='GET')return json({service:'wardrobe',mode:env.RUNTIME_MODE||'disabled',configured:configured(env)});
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
   if(path==='/api/wardrobes'&&request.method==='GET')return json(await store.lists(webActor(await requireUser(request,env))));
   if(path==='/api/items'&&request.method==='GET')return json(await store.listItems(webActor(await requireUser(request,env)),url.searchParams.get('wardrobe_id'),url.searchParams.get('q')||''));
   if(path==='/api/items'&&request.method==='POST'){
     sameOrigin(request,env.APP_ORIGIN);const actor=webActor(await requireUser(request,env));
     const length=Number(request.headers.get('content-length')||0);if(length>16000)throw new AppError(413,'Request too large');
     const raw=await request.text();if(raw.length>16000)throw new AppError(413,'Request too large');
     let a;try{a=JSON.parse(raw);}catch{throw new AppError(400,'Invalid JSON');}
     if(!a||typeof a!=='object')throw new AppError(400,'Invalid item');
     const result=await store.add(actor,a.wardrobe_id,a,a.request_id);return json(result,result.created?201:200);
   }
   if(path==='/items/add'&&request.method==='POST'){
     sameOrigin(request,env.APP_ORIGIN);const actor=webActor(await requireUser(request,env)), form=await request.formData(),a=Object.fromEntries(form);
     await store.add(actor,a.wardrobe_id,a,a.request_id);return redirect('/?wardrobe='+encodeURIComponent(a.wardrobe_id));
   }
   if(path==='/'&&request.method==='GET'){
     const user=await sessionUser(request,env);
     if(!user)return page('Wardrobe','<h1>Your wardrobe, in view.</h1><p>A private catalog you can share with people and connect to your AI assistant.</p><form method="post" action="/auth/login"><button>Continue with Google</button></form>',200,oauthFormHeaders('https://accounts.google.com'));
     const actor=webActor(user),wardrobes=await store.lists(actor),selected=wardrobes.find(x=>x.id===url.searchParams.get('wardrobe'))||wardrobes[0];
     const items=selected?await store.listItems(actor,selected.id):[];
     const nav=wardrobes.map(w=>'<li><a href="/?wardrobe='+encodeURIComponent(w.id)+'">'+e(w.name)+'</a> <small>'+e(w.role)+'</small></li>').join('');
     const cards=items.map(i=>'<section><strong>'+e(i.name)+'</strong><p>'+e(i.category)+' · '+e(i.color||'Not specified')+'</p><small>'+e(i.brand||'')+' '+e(i.size||'')+'</small></section>').join('');
     const form=selected&&selected.role!=='viewer'?'<section><h2>Add an item</h2><form method="post" action="/items/add"><input name="wardrobe_id" type="hidden" value="'+e(selected.id)+'"><input name="request_id" type="hidden" value="'+randomToken()+'"><label>Name <input required name="name" maxlength="120"></label><label>Category <input required name="category" maxlength="40"></label><label>Brand <input name="brand" maxlength="80"></label><label>Color <input name="color" maxlength="80"></label><label>Size <input name="size" maxlength="80"></label><button>Add item</button></form></section>':'';
     return page('Your wardrobe','<h1>'+e(selected?.name||'Wardrobe')+'</h1><p>'+e(user.display_name)+'</p><ul>'+nav+'</ul>'+ (cards||'<p>No items yet.</p>')+form+'<form method="post" action="/auth/logout"><button>Sign out of the website</button></form>');
   }
   return json({error:'Not found'},404);
  }catch(error){const status=error instanceof AppError?error.status:500;const message=error instanceof AppError?error.message:'Request could not be completed';return path.startsWith('/api/')?json({error:message},status):page('Wardrobe', '<h1>'+e(message)+'</h1><p><a href="/">Return home</a></p>',status);}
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
