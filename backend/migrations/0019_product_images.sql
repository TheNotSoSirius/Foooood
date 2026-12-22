-- Shopping tab pictures (2026-12-21): each product's photo from the store's own listing (the same page its price
-- comes from): Instacart item images (Aldi, Woodman's), images.albertsons-media.com (Jewel), i5.walmartimages.com.
ALTER TABLE products ADD COLUMN image_url TEXT;
