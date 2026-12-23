-- 2026-12-23: NO MEAT, second layer. When Claude names a product it now also says whether it contains meat or fish.
-- 0 = not asked yet: products from the packaged-food departments stay hidden until they've been checked.
ALTER TABLE item_names ADD COLUMN meat_checked INTEGER NOT NULL DEFAULT 0;
