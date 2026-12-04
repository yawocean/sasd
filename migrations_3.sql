
ALTER TABLE products ADD COLUMN colors TEXT DEFAULT '[]';
ALTER TABLE order_items ADD COLUMN color TEXT;
