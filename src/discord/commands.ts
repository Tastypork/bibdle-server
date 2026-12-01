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
