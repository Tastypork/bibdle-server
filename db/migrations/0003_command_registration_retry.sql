-- Databases that already applied 0002 need the completion flag and the
-- entry-point step. Fresh databases get both from 0002; these statements
-- are safe to run either way.

ALTER TABLE command_registrations
  ADD COLUMN IF NOT EXISTS complete boolean NOT NULL DEFAULT false;

ALTER TABLE command_registrations DROP CONSTRAINT IF EXISTS command_registrations_step_check;

ALTER TABLE command_registrations
  ADD CONSTRAINT command_registrations_step_check
  CHECK (step IN ('token', 'commands', 'entry_point'));
