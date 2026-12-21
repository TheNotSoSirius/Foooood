-- The Shopping tab and matching both need each product's newest price ("MAX(observed_at) per product"). With every
-- fruit and vegetable read daily the history grows to hundreds of thousands of rows: index it by product.
CREATE INDEX IF NOT EXISTS idx_obs_product_time ON price_observations(product_id, observed_at DESC);
