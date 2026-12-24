-- 2026-12-23, round 3 of using the database less: a recipe carries its own ingredient list, so opening Tonight reads one
-- row per recipe instead of about ten. recipe_ingredients and ingredients stay, unused, until the live results have been
-- compared (a recipe without a list here still falls back to them).
ALTER TABLE recipes ADD COLUMN ingredients_json TEXT;

UPDATE recipes SET ingredients_json = (
  SELECT json_group_array(json_object('name', x.name, 'text', x.raw_text, 'quantity', x.quantity, 'unit', x.unit, 'optional', x.optional, 'category', x.category))
    FROM (SELECT COALESCE(i.normalized_name, ri.raw_text) AS name, ri.raw_text, ri.quantity, ri.unit, ri.optional, i.category
            FROM recipe_ingredients ri LEFT JOIN ingredients i ON i.id = ri.ingredient_id
           WHERE ri.recipe_id = recipes.id ORDER BY ri.position) x);
