-- Sanitized Discord error for a failed registration attempt.
-- code, message, and field errors only. Tokens and environment values are not stored.

ALTER TABLE command_registrations
  ADD COLUMN IF NOT EXISTS error_detail text;
