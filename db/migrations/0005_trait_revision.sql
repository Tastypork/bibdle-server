-- Lets a trait-parser change re-read the same ciphertext. content_hash stays
-- the ciphertext digest. trait_revision 0 is every import from before this column.

ALTER TABLE content_imports
  ADD COLUMN IF NOT EXISTS trait_revision integer NOT NULL DEFAULT 0;
