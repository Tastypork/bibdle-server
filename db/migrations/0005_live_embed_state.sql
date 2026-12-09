-- One publisher at a time per live message. A function instance takes a lease on
-- the row before it renders and sends. Another instance that finds the lease
-- held sets dirty and leaves, and the holder publishes again before it lets go.
-- message_id is null while the first post is being claimed.

ALTER TABLE live_embeds ALTER COLUMN message_id DROP NOT NULL;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS lease_until timestamptz;

ALTER TABLE live_embeds ADD COLUMN IF NOT EXISTS dirty boolean NOT NULL DEFAULT false;
