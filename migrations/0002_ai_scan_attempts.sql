-- DEV first. No image, prompt or response contents are stored here.
CREATE TABLE IF NOT EXISTS ai_scan_attempts (
 id TEXT PRIMARY KEY,
 day TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),
 status TEXT NOT NULL CHECK(status IN ('reserved','success','failed')),
 input_tokens INTEGER,
 output_tokens INTEGER
);
CREATE INDEX IF NOT EXISTS ai_scan_attempts_day_actor ON ai_scan_attempts(day,actor_id);
