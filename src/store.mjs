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
  async listItems(actor, wardrobeId, query='', limit=50, offset=0) {
    needScope(actor,'mcp:read');
    wardrobeId=field(wardrobeId,80,true);
    query=field(query,100)??'';
    if (!Number.isInteger(limit) || limit<1 || limit>100 || !Number.isSafeInteger(offset) || offset<0 || offset>1000000) throw new AppError(400,'Invalid pagination');
    const visible=await this.db.prepare(`SELECT w.id FROM wardrobes w WHERE w.id=? AND ${readable}`).bind(wardrobeId,actor.userId,actor.userId).first();
    if(!visible) throw new AppError(404,'Wardrobe not found');
    return (await this.db.prepare(`SELECT ${selectItem} FROM items i JOIN wardrobes w ON w.id=i.wardrobe_id
      WHERE w.id=? AND ${readable} AND i.status='active'
      AND (?='' OR instr(lower(i.name||' '||i.category||' '||coalesce(i.brand,'')||' '||coalesce(i.color,'')||' '||coalesce(i.size,'')||' '||coalesce(i.notes,'')),lower(?))>0)
      ORDER BY i.created_at DESC,i.id LIMIT ? OFFSET ?`).bind(wardrobeId,actor.userId,actor.userId,query,query,limit,offset).all()).results;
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
  async wardrobe(actor, wardrobeId, permission='read') {
    needScope(actor,'mcp:read');
    if(permission!=='read')needScope(actor,'mcp:write');
    const uid=actor.userId;
    const where=permission==='owner'?'w.owner_id=?':permission==='write'?writable:readable;
    const row=await this.db.prepare(`SELECT w.id,w.name,w.kind,CASE WHEN w.owner_id=? THEN 'owner' ELSE g.role END AS role
      FROM wardrobes w LEFT JOIN wardrobe_grants g ON g.wardrobe_id=w.id AND g.user_id=?
      WHERE w.id=? AND ${where}`).bind(uid,uid,field(wardrobeId,80,true),uid,...(permission==='owner'?[]:[uid])).first();
    if(!row)throw new AppError(404,'Wardrobe not found');
    return row;
  }
  async catalog(actor, wardrobeId, options={}) {
    const wardrobe=await this.wardrobe(actor,wardrobeId), uid=actor.userId;
    const query=field(options.query,100)??'', category=field(options.category,40)??'';
    const status=options.status==='archived'?'archived':'active';
    const sort=options.sort==='name'?'name':options.sort==='oldest'?'oldest':'newest';
    const order={newest:'i.created_at DESC,i.id DESC',oldest:'i.created_at,i.id',name:'i.name COLLATE NOCASE,i.id'}[sort];
    const page=Number(options.page)||1, size=24;
    if(!Number.isSafeInteger(page)||page<1||page>40000)throw new AppError(400,'Invalid page');
    const base=`FROM items i JOIN wardrobes w ON w.id=i.wardrobe_id WHERE w.id=? AND ${readable}`;
    const filter=` AND i.status=? AND (?='' OR i.category=?) AND (?='' OR instr(lower(i.name||' '||i.category||' '||coalesce(i.brand,'')||' '||coalesce(i.color,'')||' '||coalesce(i.size,'')||' '||coalesce(i.notes,'')),lower(?))>0)`;
    const identity=[wardrobe.id,uid,uid], args=[...identity,status,category,category,query,query];
    const [counts,categories,total]=await Promise.all([
      this.db.prepare(`SELECT i.status,count(*) AS n ${base} GROUP BY i.status`).bind(...identity).all(),
      this.db.prepare(`SELECT DISTINCT i.category ${base} AND i.status=? ORDER BY i.category COLLATE NOCASE LIMIT 200`).bind(...identity,status).all(),
      this.db.prepare(`SELECT count(*) AS n ${base}${filter}`).bind(...args).first()
    ]);
    const pages=Math.max(1,Math.ceil(total.n/size)), current=Math.min(page,pages);
    const items=await this.db.prepare(`SELECT ${selectItem} ${base}${filter} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...args,size,(current-1)*size).all();
    return {wardrobe,items:items.results,counts:Object.fromEntries(counts.results.map(x=>[x.status,x.n])),categories:categories.results.map(x=>x.category),total:total.n,page:current,pages,query,category,status,sort};
  }
  async getItem(actor, wardrobeId, itemId, permission='read') {
    needScope(actor,'mcp:read'); if(permission==='write')needScope(actor,'mcp:write');
    const uid=actor.userId;
    const row=await this.db.prepare(`SELECT ${selectItem} FROM items i JOIN wardrobes w ON w.id=i.wardrobe_id WHERE w.id=? AND i.id=? AND ${permission==='write'?writable:readable}`).bind(field(wardrobeId,80,true),field(itemId,80,true),uid,uid).first();
    if(!row)throw new AppError(404,'Item not found');
    return row;
  }
  async updateItem(actor, wardrobeId, itemId, input) {
    const current=await this.getItem(actor,wardrobeId,itemId,'write');
    const data=normalizeItem(input), uid=actor.userId, values=Object.values(data);
    const changed="(i.name IS NOT ? OR i.category IS NOT ? OR i.color IS NOT ? OR i.brand IS NOT ? OR i.size IS NOT ? OR i.notes IS NOT ?)";
    const access=`i.id=? AND i.wardrobe_id=? AND EXISTS (SELECT 1 FROM wardrobes w WHERE w.id=i.wardrobe_id AND ${writable})`;
    const args=[current.id,current.wardrobe_id,uid,uid];
    // Both statements run atomically; check the grant again at mutation time.
    await this.db.batch([
      this.db.prepare(`INSERT INTO audit_events(wardrobe_id,actor_id,item_id,action) SELECT i.wardrobe_id,?,i.id,'item.updated' FROM items i WHERE ${access} AND ${changed}`).bind(uid,...args,...values),
      this.db.prepare(`UPDATE items AS i SET name=?,category=?,color=?,brand=?,size=?,notes=? WHERE ${access} AND ${changed}`).bind(...values,...args,...values)
    ]);
    return this.getItem(actor,wardrobeId,itemId,'write');
  }
  async setStatus(actor, wardrobeId, itemId, status) {
    if(!['active','archived'].includes(status))throw new AppError(400,'Invalid item status');
    const current=await this.getItem(actor,wardrobeId,itemId,'write'), uid=actor.userId;
    const access=`i.id=? AND i.wardrobe_id=? AND EXISTS (SELECT 1 FROM wardrobes w WHERE w.id=i.wardrobe_id AND ${writable}) AND i.status<>?`;
    const args=[current.id,current.wardrobe_id,uid,uid,status];
    await this.db.batch([
      this.db.prepare(`INSERT INTO audit_events(wardrobe_id,actor_id,item_id,action) SELECT i.wardrobe_id,?,i.id,? FROM items i WHERE ${access}`).bind(uid,status==='active'?'item.restored':'item.archived',...args),
      this.db.prepare(`UPDATE items AS i SET status=? WHERE ${access}`).bind(status,...args)
    ]);
    return this.getItem(actor,wardrobeId,itemId,'write');
  }
  async createWardrobe(actor, name, requestId) {
    needScope(actor,'mcp:read');needScope(actor,'mcp:write');
    name=field(name,80,true); const id=field(requestId,80,true);
    if(!/^[a-f0-9]{64}$/.test(id))throw new AppError(400,'Invalid request ID');
    await this.db.prepare("INSERT INTO wardrobes(id,owner_id,name,kind) VALUES(?,?,?,'shared') ON CONFLICT(id) DO NOTHING").bind(id,actor.userId,name).run();
    const result=await this.wardrobe(actor,id,'owner');
    if(result.name!==name||result.kind!=='shared')throw new AppError(409,'Request ID already used');
    return result;
  }
  async renameWardrobe(actor, wardrobeId, name) {
    const wardrobe=await this.wardrobe(actor,wardrobeId,'owner');
    await this.db.prepare('UPDATE wardrobes SET name=? WHERE id=? AND owner_id=?').bind(field(name,80,true),wardrobe.id,actor.userId).run();
    return this.wardrobe(actor,wardrobeId,'owner');
  }
  async listGrants(actor, wardrobeId) {
    const wardrobe=await this.wardrobe(actor,wardrobeId,'owner');
    return (await this.db.prepare(`SELECT u.id,u.display_name,u.email,g.role FROM wardrobe_grants g JOIN users u ON u.id=g.user_id JOIN wardrobes w ON w.id=g.wardrobe_id WHERE w.id=? AND w.owner_id=? ORDER BY u.display_name LIMIT 100`).bind(wardrobe.id,actor.userId).all()).results;
  }
  async grant(actor, wardrobeId, email, role) {
    const wardrobe=await this.wardrobe(actor,wardrobeId,'owner');
    email=field(email,254,true).toLowerCase();
    if(!['viewer','editor'].includes(role))throw new AppError(400,'Invalid access role');
    const result=await this.db.prepare(`INSERT INTO wardrobe_grants(wardrobe_id,user_id,role)
      SELECT w.id,u.id,? FROM wardrobes w JOIN users u ON lower(u.email)=?
      WHERE w.id=? AND w.owner_id=? AND u.id<>w.owner_id AND (SELECT count(*) FROM users WHERE lower(email)=?)=1
      ON CONFLICT(wardrobe_id,user_id) DO UPDATE SET role=excluded.role RETURNING user_id`).bind(role,email,wardrobe.id,actor.userId,email).first();
    if(!result)throw new AppError(400,'No eligible account found. Ask the person to sign in to Wardrobe first.');
    return {role};
  }
  async revoke(actor, wardrobeId, userId) {
    const wardrobe=await this.wardrobe(actor,wardrobeId,'owner');
    await this.db.prepare(`DELETE FROM wardrobe_grants WHERE wardrobe_id=? AND user_id=? AND EXISTS (SELECT 1 FROM wardrobes w WHERE w.id=wardrobe_grants.wardrobe_id AND w.owner_id=?)`).bind(wardrobe.id,field(userId,80,true),actor.userId).run();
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
