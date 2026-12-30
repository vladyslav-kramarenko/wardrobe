PRAGMA foreign_keys = ON;
CREATE TABLE users (
 id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL,
 display_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE wardrobes (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id),
 name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'personal' CHECK(kind IN ('personal','shared')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX one_personal_wardrobe ON wardrobes(owner_id) WHERE kind='personal';
CREATE TABLE wardrobe_grants (
 wardrobe_id TEXT NOT NULL REFERENCES wardrobes(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('viewer','editor')),
 PRIMARY KEY(wardrobe_id,user_id)
);
CREATE TABLE items (
 id TEXT PRIMARY KEY, wardrobe_id TEXT NOT NULL REFERENCES wardrobes(id),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 40),
 color TEXT, brand TEXT, size TEXT, notes TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
 created_by TEXT NOT NULL REFERENCES users(id),
 request_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(wardrobe_id,created_by,request_id)
);
CREATE INDEX items_by_wardrobe ON items(wardrobe_id,status,created_at,id);
CREATE TABLE audit_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, wardrobe_id TEXT NOT NULL REFERENCES wardrobes(id),
 actor_id TEXT NOT NULL REFERENCES users(id), item_id TEXT NOT NULL REFERENCES items(id),
 action TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER item_insert_audit AFTER INSERT ON items BEGIN
 INSERT INTO audit_events(wardrobe_id,actor_id,item_id,action)
 VALUES (NEW.wardrobe_id,NEW.created_by,NEW.id,'item.created');
END;
CREATE TABLE web_sessions (
 token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
 expires_at INTEGER NOT NULL
);
CREATE INDEX session_expiry ON web_sessions(expires_at);
CREATE TABLE login_attempts (
 state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL,
 verifier TEXT NOT NULL, return_path TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX login_expiry ON login_attempts(expires_at);
