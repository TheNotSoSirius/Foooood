-- M4: what kind of dish each recipe is, so Tonight's Top 3 only suggests actual dinners.
ALTER TABLE recipes ADD COLUMN course TEXT;  -- main | bread | side | snack | breakfast | dessert | drink | condiment; NULL = not tagged yet
