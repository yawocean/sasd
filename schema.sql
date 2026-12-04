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
