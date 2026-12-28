export const schema = `
CREATE TABLE IF NOT EXISTS telegram_nonce (
  nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS telegram_nonce_expiry ON telegram_nonce(expires);
CREATE TABLE IF NOT EXISTS telegram_updates (
  bot TEXT NOT NULL, update_id INTEGER NOT NULL, callback TEXT, at INTEGER NOT NULL,
  PRIMARY KEY(bot,update_id), UNIQUE(bot,callback)
);
CREATE TABLE IF NOT EXISTS telegram_consent (
  user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0, challenge TEXT, until INTEGER,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS telegram_outbox (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type TEXT NOT NULL, entity TEXT NOT NULL,
  version INTEGER NOT NULL, payload TEXT NOT NULL, template TEXT NOT NULL, revision INTEGER NOT NULL,
  created INTEGER NOT NULL, due INTEGER NOT NULL, expires INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0, ticket TEXT, at INTEGER NOT NULL,
  UNIQUE(user_id,type,entity,version)
);
CREATE INDEX IF NOT EXISTS telegram_due ON telegram_outbox(state,due);
CREATE INDEX IF NOT EXISTS telegram_recipient ON telegram_outbox(user_id,state);
CREATE TABLE IF NOT EXISTS telegram_attempts (
  ticket TEXT PRIMARY KEY, notification TEXT NOT NULL REFERENCES telegram_outbox(id),
  at INTEGER NOT NULL, outcome TEXT NOT NULL, finished INTEGER
);
`

// Per-install binding and flood control survive a worker restart.
export const migrations = [`
CREATE TABLE IF NOT EXISTS telegram_delivery (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  bot_id TEXT, resume_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO telegram_delivery(singleton) VALUES(1);
`, `
ALTER TABLE telegram_consent ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE telegram_outbox ADD COLUMN consent_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE telegram_updates ADD COLUMN reported INTEGER NOT NULL DEFAULT 0;
-- Old events without an active consent must stay invalid after the upgrade.
UPDATE telegram_outbox SET consent_generation=-1 WHERE NOT EXISTS (
  SELECT 1 FROM telegram_consent WHERE user_id=telegram_outbox.user_id AND enabled=1
);
`,`
CREATE TABLE telegram_seen(user_id TEXT PRIMARY KEY,at INTEGER NOT NULL) STRICT;
CREATE TABLE telegram_phone(user_id TEXT PRIMARY KEY,challenge TEXT NOT NULL,expires INTEGER NOT NULL,phone TEXT) STRICT;
`]
