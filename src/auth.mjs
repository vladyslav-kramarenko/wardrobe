import {WardrobeStore,AppError} from './store.mjs';
import {cookie,setCookie,randomToken,hash,pkce,redirect,safeReturn} from './security.mjs';
const SESSION='__Host-wardrobe_session', LOGIN='__Host-wardrobe_login';
const now=()=>Math.floor(Date.now()/1000);
export function configured(env) {return env.RUNTIME_MODE==='preview' && !!(env.DB&&env.OAUTH_KV&&env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET&&env.DEV_ALLOWED_EMAILS);}
export async function sessionUser(request,env){
  const value=cookie(request,SESSION);
  if(!/^[a-f0-9]{64}$/.test(value))return null;
  const user=await env.DB.prepare('SELECT u.id,u.display_name,u.email FROM web_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?').bind(await hash(value),now()).first();
  return user && (env.DEV_ALLOWED_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).includes(user.email.toLowerCase()) ? user : null;
}
export async function startGoogle(request,env,returnPath){
  if(!configured(env))throw new AppError(503,'Google sign-in is not configured for this preview.');
  const state=randomToken(), browser=randomToken(), verifier=randomToken();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_attempts WHERE expires_at<=?').bind(now()),
    env.DB.prepare('INSERT INTO login_attempts(state_hash,browser_hash,verifier,return_path,expires_at) VALUES(?,?,?,?,?)').bind(await hash(state),await hash(browser),verifier,safeReturn(returnPath,env.APP_ORIGIN),now()+600)
  ]);
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:env.APP_ORIGIN+'/auth/google/callback',response_type:'code',scope:'openid email profile',state,code_challenge:await pkce(verifier),code_challenge_method:'S256',prompt:'select_account'}).toString();
  return redirect(url.toString(),[setCookie(LOGIN,browser,600)]);
}
export async function finishGoogle(request,env){
  if(!configured(env))throw new AppError(503,'Google sign-in not configured');
  const url=new URL(request.url), state=url.searchParams.get('state')||'', code=url.searchParams.get('code'), browser=cookie(request,LOGIN);
  if(!code||!/^[a-f0-9]{64}$/.test(state)||!/^[a-f0-9]{64}$/.test(browser))throw new AppError(400,'Invalid login callback');
  // Atomic consume: a callback cannot be replayed or used in another browser.
  const attempt=await env.DB.prepare('DELETE FROM login_attempts WHERE state_hash=? AND browser_hash=? AND expires_at>? RETURNING verifier,return_path').bind(await hash(state),await hash(browser),now()).first();
  if(!attempt)throw new AppError(400,'Expired or invalid login');
  const tokenResponse=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:env.APP_ORIGIN+'/auth/google/callback',code_verifier:attempt.verifier})});
  if(!tokenResponse.ok)throw new AppError(401,'Google token exchange failed');
  const token=await tokenResponse.json();
  if(typeof token.access_token!=='string')throw new AppError(401,'Google token missing');
  const response=await fetch('https://openidconnect.googleapis.com/v1/userinfo',{redirect:'error',headers:{Authorization:'Bearer '+token.access_token}});
  if(!response.ok)throw new AppError(401,'Google identity unavailable');
  const profile=await response.json();
  const allow=new Set(env.DEV_ALLOWED_EMAILS.split(',').map(x=>x.trim().toLowerCase()).filter(Boolean));
  if(profile.email_verified!==true||typeof profile.email!=='string'||!allow.has(profile.email.toLowerCase()))throw new AppError(403,'This preview is invitation-only');
  const user=await new WardrobeStore(env.DB).upsertIdentity(profile);
  const session=randomToken(), old=cookie(request,SESSION);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM web_sessions WHERE expires_at<=? OR token_hash=?').bind(now(),await hash(old)),
    env.DB.prepare('INSERT INTO web_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(await hash(session),user.id,now()+86400)
  ]);
  return redirect(safeReturn(attempt.return_path,env.APP_ORIGIN),[setCookie(LOGIN,'',0),setCookie(SESSION,session,86400)]);
}
export async function logout(request,env){
  const old=cookie(request,SESSION);
  if(old)await env.DB.prepare('DELETE FROM web_sessions WHERE token_hash=?').bind(await hash(old)).run();
  return redirect('/',[setCookie(SESSION,'',0)]);
}
