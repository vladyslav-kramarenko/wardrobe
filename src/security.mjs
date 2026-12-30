import {AppError} from './store.mjs';
export function randomToken() {return Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');}
export async function sha(value) {return new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));}
export async function hash(value) {return Array.from(await sha(value),b=>b.toString(16).padStart(2,'0')).join('');}
export async function pkce(value) {return btoa(String.fromCharCode(...await sha(value))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');}
export function cookie(request,name) {return (request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)||'';}
export function setCookie(name,value,maxAge) {return name+'='+value+'; Path=/; Max-Age='+maxAge+'; Secure; HttpOnly; SameSite=Lax';}
export function sameOrigin(request,origin) {if(request.headers.get('origin')!==origin) throw new AppError(403,'Invalid request origin');}
export function safeReturn(value,origin) {
  if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//')) return '/';
  try {const u=new URL(value,origin);return u.origin===origin && (u.pathname==='/'||u.pathname==='/authorize') ? u.pathname+u.search : '/';} catch {return '/';}
}
export function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
export function secureHeaders(extra={}){return {'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",...extra};}
// Chromium applies form-action to the redirect chain, not just the initial POST.
// Permit precisely the validated OAuth destination's origin on its form only.
export function oauthFormHeaders(destination){
  const u=new URL(destination);
  if(!/^https?:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::[0-9]+)?$/i.test(u.origin)||u.username||u.password)throw new AppError(400,'Invalid OAuth form destination');
  return {'Content-Security-Policy':secureHeaders()['Content-Security-Policy'].replace("form-action 'self';","form-action 'self' "+u.origin+";")};
}
// HTML forms need their real Origin for strict CSRF validation; same-origin still suppresses cross-site referrers.
export function page(title,body,status=200,extra={}) {return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escapeHtml(title)+'</title><style>body{font:16px system-ui;background:#f7f5f0;color:#262924;max-width:48rem;margin:4rem auto;padding:0 1.25rem}h1{font:normal 3rem Georgia,serif}a,button{color:#24382b}button,input,select{font:inherit;padding:.65rem;border:1px solid #bbb;border-radius:6px}button{background:#e6ebe2;cursor:pointer}form{display:grid;gap:.75rem;margin:1rem 0}section{background:white;border:1px solid #e0ddd4;border-radius:12px;padding:1.25rem;margin:1rem 0}small{color:#555}</style><body><header><a href="/">Wardrobe</a></header><main>'+body+'</main></body></html>',{status,headers:secureHeaders({'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin',...extra})});}
export function redirect(location,cookies=[]){const headers=new Headers(secureHeaders({Location:location}));for(const c of cookies)headers.append('Set-Cookie',c);return new Response(null,{status:303,headers});}
