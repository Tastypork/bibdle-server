-- Scripture or Shakespeare may be orange (one round right). Every finished
-- box is green, yellow, orange, or red. The previous check excluded orange
-- for that mode.

DO $$
DECLARE
  legacy_name text;
BEGIN
  SELECT con.conname INTO legacy_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE rel.relname = 'games'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%shakespeare%'
    AND pg_get_constraintdef(con.oid) ILIKE '%yellow%'
    AND pg_get_constraintdef(con.oid) ILIKE '%orange%';
  IF legacy_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE games DROP CONSTRAINT %I', legacy_name);
  END IF;
END $$;

ALTER TABLE games DROP CONSTRAINT IF EXISTS games_box_colors;

ALTER TABLE games
  ADD CONSTRAINT games_box_colors
  CHECK (box IS NULL OR box IN ('green', 'yellow', 'orange', 'red'));
