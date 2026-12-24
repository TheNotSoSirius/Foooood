-- 2026-12-23, round 2 of using the database less (src/prices.ts): a product carries its own current price, so a changed
-- price is 2 rows written (the product + price_history) instead of about 7, and the price list reads one row per product.
ALTER TABLE products ADD COLUMN term TEXT;
ALTER TABLE products ADD COLUMN price REAL;
ALTER TABLE products ADD COLUMN regular_price REAL;
ALTER TABLE products ADD COLUMN unit_price REAL;
ALTER TABLE products ADD COLUMN unit_basis TEXT;
ALTER TABLE products ADD COLUMN in_stock INTEGER;
ALTER TABLE products ADD COLUMN source TEXT;
ALTER TABLE products ADD COLUMN price_at TEXT;      -- when this price was last seen (rewritten every 15 days while unchanged)

-- One row per price change. No separate index and no counter: 1 row written.
CREATE TABLE price_history (
  product_id     INTEGER NOT NULL,
  observed_at    TEXT NOT NULL,
  price          REAL NOT NULL,
  regular_price  REAL,
  source         TEXT NOT NULL,
  PRIMARY KEY (product_id, observed_at)
) WITHOUT ROWID;

-- Added by hand on the live database; each one costs an extra write per saved product or name, and nothing needs them.
DROP INDEX IF EXISTS idx_products_updated_at;
DROP INDEX IF EXISTS idx_item_names_source_grp;
DROP INDEX IF EXISTS idx_item_names_meat;

-- Each product's newest price so far. price_observations stays, unused, until the live results have been compared.
UPDATE products SET (term, price, regular_price, unit_price, unit_basis, in_stock, source, price_at) =
  (SELECT o.term, o.price, o.regular_price, o.unit_price, o.unit_basis, o.in_stock, o.source, o.observed_at
     FROM price_observations o WHERE o.product_id = products.id ORDER BY o.observed_at DESC, o.id DESC LIMIT 1)
 WHERE EXISTS (SELECT 1 FROM price_observations o WHERE o.product_id = products.id AND o.observed_at > COALESCE(products.price_at, ''));
