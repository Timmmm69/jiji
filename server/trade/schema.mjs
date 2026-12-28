// All writes run in the dispatcher's BEGIN IMMEDIATE. The ledger is the only stock balance.
export const schema = `
CREATE TABLE IF NOT EXISTS trade_movements (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  variantId TEXT NOT NULL,
  at INTEGER NOT NULL,
  actorId TEXT NOT NULL,
  type TEXT NOT NULL,
  entityId TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  physical INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  isolated INTEGER NOT NULL DEFAULT 0,
  transit INTEGER NOT NULL DEFAULT 0,
  receiptId TEXT,
  receiptRow TEXT,
  cost INTEGER CHECK (cost >= 0),
  UNIQUE(receiptId,receiptRow)
) STRICT;
CREATE INDEX IF NOT EXISTS trade_by_variant ON trade_movements(variantId,seq);
CREATE TRIGGER IF NOT EXISTS trade_immutable_update BEFORE UPDATE ON trade_movements
BEGIN SELECT RAISE(ABORT,'trade ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trade_immutable_delete BEFORE DELETE ON trade_movements
BEGIN SELECT RAISE(ABORT,'trade ledger is append-only'); END;
CREATE VIEW IF NOT EXISTS trade_stock AS
  SELECT variantId, sum(physical) physical, sum(reserved) reserved, sum(isolated) isolated,
    sum(transit) transit, sum(physical-reserved-isolated) free
  FROM trade_movements GROUP BY variantId;

CREATE TABLE IF NOT EXISTS trade_orders (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  userId TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('new','agreed','transit','returning','cancelled','expired','sold')),
  version INTEGER NOT NULL CHECK(version > 0),
  termsVersion INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  remindAt INTEGER NOT NULL,
  remindedAt INTEGER,
  expiresAt INTEGER NOT NULL,
  agreedAt INTEGER,
  lines TEXT NOT NULL CHECK(json_valid(lines)),
  total INTEGER NOT NULL CHECK(total > 0)
) STRICT;
CREATE INDEX IF NOT EXISTS trade_by_owner ON trade_orders(userId,seq);
CREATE INDEX IF NOT EXISTS trade_deadlines ON trade_orders(status,expiresAt,remindAt);
CREATE TABLE IF NOT EXISTS trade_contacts (
  orderId TEXT PRIMARY KEY REFERENCES trade_orders(id),
  contact TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS trade_revisions (
  orderId TEXT NOT NULL REFERENCES trade_orders(id),
  version INTEGER NOT NULL,
  at INTEGER NOT NULL,
  actorId TEXT NOT NULL,
  type TEXT NOT NULL,
  reason TEXT NOT NULL,
  lines TEXT NOT NULL CHECK(json_valid(lines)),
  total INTEGER NOT NULL,
  agreedAt INTEGER,
  PRIMARY KEY(orderId,version)
) STRICT;

CREATE TABLE IF NOT EXISTS trade_sales (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  orderId TEXT UNIQUE REFERENCES trade_orders(id),
  at INTEGER NOT NULL,
  actorId TEXT NOT NULL,
  total INTEGER NOT NULL CHECK(total > 0)
) STRICT;
CREATE INDEX IF NOT EXISTS trade_sale_dates ON trade_sales(at);
CREATE TABLE IF NOT EXISTS trade_sale_lines (
  saleId TEXT NOT NULL REFERENCES trade_sales(id),
  variantId TEXT NOT NULL,
  title TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 100000),
  price INTEGER NOT NULL CHECK(price > 0),
  PRIMARY KEY(saleId, variantId)
) STRICT;
CREATE TABLE IF NOT EXISTS trade_returns (
  id TEXT PRIMARY KEY,
  saleId TEXT,
  orderId TEXT REFERENCES trade_orders(id),
  variantId TEXT NOT NULL,
  title TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 100000),
  at INTEGER NOT NULL,
  decision TEXT CHECK(decision IN ('release','discard')),
  CHECK((saleId IS NULL) != (orderId IS NULL)),
  FOREIGN KEY(saleId,variantId) REFERENCES trade_sale_lines(saleId,variantId),
  UNIQUE(orderId,variantId)
) STRICT;
CREATE INDEX IF NOT EXISTS trade_sold_returns ON trade_returns(saleId,variantId);
CREATE INDEX IF NOT EXISTS trade_return_dates ON trade_returns(at);
CREATE INDEX IF NOT EXISTS trade_for_inspection ON trade_returns(decision,at);
`
