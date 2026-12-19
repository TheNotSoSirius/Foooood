-- Phase 4 / Round 2: which part of the store an item is in, so the shopping list can be walked aisle by aisle.
-- Claude decides it along with the shelf life (once per item). Rows from before stay NULL until asked again.
ALTER TABLE shelf_life ADD COLUMN section TEXT;
