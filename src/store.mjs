export class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const readable = `(w.owner_id=? OR EXISTS (SELECT 1 FROM wardrobe_grants g WHERE g.wardrobe_id=w.id AND g.user_id=?))`;
const writable = `(w.owner_id=? OR EXISTS (SELECT 1 FROM wardrobe_grants g WHERE g.wardrobe_id=w.id AND g.user_id=? AND g.role='editor'))`;
const selectItem = 'i.id,i.wardrobe_id,i.name,i.category,i.color,i.brand,i.size,i.notes,i.status,i.created_at';
const optionalKeys = ['color','brand','size','notes'];
function field(value, max, required=false) {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim()))
    throw new AppError(400,'Invalid item field');
  return value.trim() || null;
}
export function normalizeItem(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(400,'Invalid item');
  const result={name:field(input.name,120,true),category:field(input.category,40,true)};
  for(const k of optionalKeys) result[k]=field(input[k], k==='notes'?1000:80);
  return result;
}
export function needScope(actor, scope) {
  if (!actor?.userId) throw new AppError(401,'Sign in required');
  if (!Array.isArray(actor.scopes) || !actor.scopes.includes(scope)) throw new AppError(403,'Insufficient scope');
}
export class WardrobeStore {
  constructor(db) {this.db=db;}
  async lists(actor) {
    needScope(actor,'mcp:read');
    return (await this.db.prepare(`SELECT w.id,w.name,w.kind,CASE WHEN w.owner_id=? THEN 'owner' ELSE g.role END AS role
      FROM wardrobes w LEFT JOIN wardrobe_grants g ON g.wardrobe_id=w.id AND g.user_id=?
      WHERE ${readable} ORDER BY w.name,w.id LIMIT 100`).bind(actor.userId,actor.userId,actor.userId,actor.userId).all()).results;
  }
  async listItems(actor, wardrobeId, query='', limit=50) {
    needScope(actor,'mcp:read');
    wardrobeId=field(wardrobeId,80,true);
    query=field(query,100)??'';
    if (!Number.isInteger(limit) || limit<1 || limit>100) throw new AppError(400,'Limit must be 1–100');
    const visible=await this.db.prepare(`SELECT w.id FROM wardrobes w WHERE w.id=? AND ${readable}`).bind(wardrobeId,actor.userId,actor.userId).first();
    if(!visible) throw new AppError(404,'Wardrobe not found');
    return (await this.db.prepare(`SELECT ${selectItem} FROM items i JOIN wardrobes w ON w.id=i.wardrobe_id
      WHERE w.id=? AND ${readable} AND i.status='active'
      AND (?='' OR instr(lower(i.name||' '||i.category||' '||coalesce(i.brand,'')||' '||coalesce(i.color,'')),lower(?))>0)
      ORDER BY i.created_at DESC,i.id LIMIT ?`).bind(wardrobeId,actor.userId,actor.userId,query,query,limit).all()).results;
  }
  async add(actor, wardrobeId, input, requestId) {
    needScope(actor,'mcp:read'); needScope(actor,'mcp:write');
    wardrobeId=field(wardrobeId,80,true); requestId=field(requestId,100,true);
    const data=normalizeItem(input), uid=actor.userId;
    // Permission is checked inside the mutation itself, not only on an earlier read.
    const inserted=await this.db.prepare(`INSERT INTO items(id,wardrobe_id,name,category,color,brand,size,notes,created_by,request_id)
      SELECT ?,w.id,?,?,?,?,?,?,?,? FROM wardrobes w WHERE w.id=? AND ${writable}
      ON CONFLICT(wardrobe_id,created_by,request_id) DO NOTHING RETURNING id`)
      .bind(crypto.randomUUID(),data.name,data.category,data.color,data.brand,data.size,data.notes,uid,requestId,wardrobeId,uid,uid).first();
    const existing=await this.db.prepare(`SELECT ${selectItem} FROM items i JOIN wardrobes w ON w.id=i.wardrobe_id
      WHERE w.id=? AND i.created_by=? AND i.request_id=? AND ${writable}`).bind(wardrobeId,uid,requestId,uid,uid).first();
    if(!existing) throw new AppError(404,'Writable wardrobe not found');
    if(!inserted && Object.keys(data).some(k=>existing[k]!==data[k])) throw new AppError(409,'Request ID already used for a different item');
    return {item:existing,created:!!inserted};
  }
  async upsertIdentity(profile) {
    // The caller must obtain this profile from Google's authenticated userinfo endpoint.
    if(typeof profile?.sub!=='string' || !profile.sub || profile.email_verified!==true || typeof profile.email!=='string') throw new AppError(403,'Verified Google identity required');
    const id=crypto.randomUUID();
    await this.db.batch([
      this.db.prepare(`INSERT INTO users(id,google_sub,email,display_name) VALUES(?,?,?,?)
      ON CONFLICT(google_sub) DO UPDATE SET email=excluded.email,display_name=excluded.display_name`).bind(id,profile.sub,profile.email,String(profile.name||'Wardrobe user').slice(0,120)),
      this.db.prepare(`INSERT INTO wardrobes(id,owner_id,name,kind) SELECT ?,id,'My wardrobe','personal' FROM users WHERE google_sub=?
      ON CONFLICT(owner_id) WHERE kind='personal' DO NOTHING`).bind(crypto.randomUUID(),profile.sub)
    ]);
    return this.db.prepare('SELECT id,email,display_name FROM users WHERE google_sub=?').bind(profile.sub).first();
  }
}
