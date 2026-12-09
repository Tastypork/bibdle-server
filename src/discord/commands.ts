/** Discord APP_HANDLER. Value 2 is DISCORD_LAUNCH_ACTIVITY and is not sent. */
export const ENTRY_POINT_APP_HANDLER = 1;

/**
 * Guild install only. Context 2 (private channels) is only valid with a user
 * install, and `dm_permission` conflicts with `contexts`, so neither is sent.
 */
const GLOBAL_INTEGRATION_TYPES = [0] as [0];
const GLOBAL_CONTEXTS = [0, 1] as [0, 1];
const SNOWFLAKE = /^\d{17,20}$/;
const ENTRY_POINT_NAME = "launch";
const ENTRY_POINT_DESCRIPTION = "Open Bibdle";

export type EntryPointSeed = {
  id?: string;
  name?: string;
  description?: string;
};

type GlobalChatCommand = {
  name: string;
  description: string;
  type: 1;
  integration_types: [0];
  contexts: [0, 1];
  options: (typeof slashCommands)[number]["options"];
};

export type EntryPointCommand = {
  id?: string;
  name: string;
  description: string;
  type: 4;
  handler: typeof ENTRY_POINT_APP_HANDLER;
  integration_types: [0];
  contexts: [0, 1];
};

export type GlobalCommand = GlobalChatCommand | EntryPointCommand;

export const slashCommands = [
  {
    name: "start",
    description: "Open Bibdle in this channel",
    options: [
      {
        name: "game",
        description: "Open one game",
        type: 3,
        required: false,
        choices: [
          { name: "Classic", value: "classic" },
          { name: "Quote", value: "quote" },
          { name: "Emoji", value: "emoji" },
          { name: "Verse", value: "verse" },
          { name: "Scripture or Shakespeare", value: "shakespeare" },
        ],
      },
    ],
  },
  {
    name: "scoreboard",
    description: "Today's or yesterday's rows for this server",
    options: [
      {
        name: "day",
        description: "Which day",
        type: 3,
        required: false,
        choices: [
          { name: "Today", value: "today" },
          { name: "Yesterday", value: "yesterday" },
        ],
      },
    ],
  },
  {
    name: "leaderboard",
    description: "This server's leaderboard",
    options: [
      {
        name: "period",
        description: "Which period",
        type: 3,
        required: false,
        choices: [
          { name: "Today", value: "today" },
          { name: "This week", value: "week" },
          { name: "This month", value: "month" },
          { name: "All time", value: "all" },
        ],
      },
    ],
  },
];

export type CommandOption = { name: string; type: number; value?: string };

export function optionValue(options: CommandOption[] | undefined, name: string): string | undefined {
  const found = options?.find((option) => option.name === name);
  return typeof found?.value === "string" ? found.value : undefined;
}

function installFields(): { integration_types: [0]; contexts: [0, 1] } {
  return {
    integration_types: [...GLOBAL_INTEGRATION_TYPES],
    contexts: [...GLOBAL_CONTEXTS],
  };
}

function clippedText(value: unknown, max: number, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > max) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return fallback;
  return trimmed;
}

/** The first PRIMARY_ENTRY_POINT command in a command list, if one is present. */
export function entryPointSeedFromList(commands: unknown): EntryPointSeed | null {
  if (!Array.isArray(commands)) return null;
  for (const command of commands) {
    if (!command || typeof command !== "object") continue;
    const record = command as Record<string, unknown>;
    if (record.type !== 4) continue;
    const seed: EntryPointSeed = {};
    if (typeof record.id === "string") seed.id = record.id;
    if (typeof record.name === "string") seed.name = record.name;
    if (typeof record.description === "string") seed.description = record.description;
    return seed;
  }
  return null;
}

/** One entry-point command. An existing snowflake id and name are kept so a bulk overwrite updates it instead of dropping it. */
export function entryPointCommand(seed?: EntryPointSeed | null): EntryPointCommand {
  const command: EntryPointCommand = {
    name: clippedText(seed?.name, 32, ENTRY_POINT_NAME),
    description: clippedText(seed?.description, 100, ENTRY_POINT_DESCRIPTION),
    type: 4,
    handler: ENTRY_POINT_APP_HANDLER,
    ...installFields(),
  };
  const id = typeof seed?.id === "string" && SNOWFLAKE.test(seed.id) ? seed.id : undefined;
  if (id) command.id = id;
  return command;
}

/**
 * Bulk global overwrite. Discord rejects this list with 50240 when an Activity
 * already has an entry-point command and the list omits it, and it allows only one.
 */
export function globalCommandPayload(seed?: EntryPointSeed | null): GlobalCommand[] {
  const commands: GlobalCommand[] = slashCommands.map((command) => ({
    name: command.name,
    description: command.description,
    type: 1,
    ...installFields(),
    options: command.options,
  }));
  commands.push(entryPointCommand(seed));
  return commands;
}
