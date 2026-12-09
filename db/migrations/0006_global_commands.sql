-- Slash commands are registered globally, so a registration no longer belongs to a guild.

ALTER TABLE command_registrations ALTER COLUMN guild_id DROP NOT NULL;
