-- Live embeds are keyed by guild, channel (thread id when the launch is a thread),
-- and Pacific day. puzzle_number is stored with that row so a later day cannot
-- reuse yesterday's message. Summary claims make the recap idempotent.

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS puzzle_number integer;

ALTER TABLE summary_posts ADD COLUMN IF NOT EXISTS puzzle_number integer;

ALTER TABLE summary_posts DROP CONSTRAINT IF EXISTS summary_posts_status_check;

ALTER TABLE summary_posts
  ADD CONSTRAINT summary_posts_status_check
  CHECK (status IN ('posted', 'skipped', 'claimed'));
