-- D1 schema for North Jersey Resells.  Apply: npx wrangler d1 execute njr-store --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS products(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
  price REAL NOT NULL CHECK(price>=0), quantity INTEGER NOT NULL DEFAULT 0 CHECK(quantity>=0),
  category TEXT DEFAULT '', featured INTEGER DEFAULT 0, new_arrival INTEGER DEFAULT 0, active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS product_images(
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  image_url TEXT NOT NULL, display_order INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS pi_prod ON product_images(product_id);
CREATE TABLE IF NOT EXISTS collections(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', cover_image TEXT,
  active INTEGER DEFAULT 1, display_order INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS product_collections(
  product_id TEXT REFERENCES products(id) ON DELETE CASCADE,
  collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE, PRIMARY KEY(product_id,collection_id));
CREATE TABLE IF NOT EXISTS orders(
  id TEXT PRIMARY KEY, confirmation_code TEXT UNIQUE NOT NULL, idempotency_key TEXT UNIQUE NOT NULL,
  customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, fulfillment TEXT NOT NULL,
  shipping_information TEXT DEFAULT '', notes TEXT DEFAULT '',
  subtotal REAL NOT NULL, shipping_cost REAL NOT NULL, total REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', payment_status TEXT NOT NULL DEFAULT 'unpaid',
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS order_items(
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT, product_name TEXT NOT NULL, image_url TEXT, unit_price REAL NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity>0), item_subtotal REAL NOT NULL);
CREATE TABLE IF NOT EXISTS testimonials(
  id TEXT PRIMARY KEY, image_url TEXT NOT NULL, active INTEGER DEFAULT 1, display_order INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS activity_log(id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT, detail TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS contact_messages(id TEXT PRIMARY KEY, name TEXT, email TEXT, message TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rate_limits(k TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS rl_k ON rate_limits(k, at);
INSERT OR IGNORE INTO settings(key,value) VALUES
 ('about_title','Hand-checked. North Jersey based.'),
 ('about_text','We source, authenticate and ship sneakers, streetwear and accessories. Every piece is inspected before it is listed.'),
 ('about_image','/assets/img/stock.jpg'),
 ('instagram','north_jerseyresells'),
 ('shipping_cost','10');
CREATE TABLE IF NOT EXISTS media(key TEXT PRIMARY KEY, type TEXT, data BLOB);
-- CRM
CREATE TABLE IF NOT EXISTS order_notes(id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, body TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS customers(email TEXT PRIMARY KEY, notes TEXT DEFAULT '', tags TEXT DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, title TEXT NOT NULL, done INTEGER DEFAULT 0, due TEXT, order_code TEXT, priority TEXT DEFAULT 'normal', created_at TEXT DEFAULT (datetime('now')));
-- v2 (already applied to live DB; see migrations_2.sql)
ALTER TABLE products ADD COLUMN discount REAL DEFAULT 0;
ALTER TABLE products ADD COLUMN size_type TEXT DEFAULT 'none';
ALTER TABLE products ADD COLUMN keep_when_sold_out INTEGER DEFAULT 1;
ALTER TABLE products ADD COLUMN low_stock INTEGER DEFAULT 2;
ALTER TABLE order_items ADD COLUMN size TEXT;
ALTER TABLE orders ADD COLUMN discount_code TEXT;
ALTER TABLE orders ADD COLUMN discount REAL DEFAULT 0;
CREATE TABLE IF NOT EXISTS product_sizes(product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE, size TEXT NOT NULL, quantity INTEGER NOT NULL DEFAULT 0 CHECK(quantity>=0), PRIMARY KEY(product_id,size));
CREATE TABLE IF NOT EXISTS discount_codes(code TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'percent', value REAL NOT NULL, min_subtotal REAL DEFAULT 0, max_uses INTEGER, uses INTEGER DEFAULT 0, expires TEXT, active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS popups(id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT DEFAULT '', image TEXT, cta_text TEXT, cta_link TEXT, code TEXT, delay INTEGER DEFAULT 4, active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS custom_requests(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, body TEXT NOT NULL, status TEXT DEFAULT 'new', created_at TEXT DEFAULT (datetime('now')));

ALTER TABLE products ADD COLUMN colors TEXT DEFAULT '[]';
ALTER TABLE order_items ADD COLUMN color TEXT;

CREATE TABLE IF NOT EXISTS promos (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, min_qty INTEGER DEFAULT 0, get_qty INTEGER DEFAULT 0, percent REAL DEFAULT 0, amount REAL DEFAULT 0, min_subtotal REAL DEFAULT 0, scope TEXT DEFAULT 'all', scope_id TEXT, starts TEXT, ends TEXT, active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
ALTER TABLE orders ADD COLUMN promo TEXT;
ALTER TABLE orders ADD COLUMN promo_discount REAL DEFAULT 0;

CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, pw_hash TEXT NOT NULL, address TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS acct_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
ALTER TABLE orders ADD COLUMN account_id TEXT;

ALTER TABLE orders ADD COLUMN stock_taken INTEGER DEFAULT 0;

ALTER TABLE products ADD COLUMN bulk TEXT DEFAULT '[]';
ALTER TABLE orders ADD COLUMN zelle_name TEXT;

ALTER TABLE accounts ADD COLUMN zelle_name TEXT;

ALTER TABLE products ADD COLUMN cost REAL;
ALTER TABLE order_items ADD COLUMN cost REAL;
ALTER TABLE orders ADD COLUMN payment_method TEXT;
