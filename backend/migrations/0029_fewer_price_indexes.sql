-- 2026-12-23: every index is one more row written per price (D1's free plan: 100,000 rows a day). These two only served
-- /v1/prices?term= and /v1/stores (not used by the app) and the daily clean-up, which can all scan. The app's price
-- queries use idx_obs_product_time.
DROP INDEX IF EXISTS idx_obs_term_store;
DROP INDEX IF EXISTS idx_obs_observed;
