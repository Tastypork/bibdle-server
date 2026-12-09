/** Display names that differ from the census name. The guess list is unchanged. */
const DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "joseph-of-nazareth": "Joseph the Carpenter",
  "joseph-6": "Joseph the Carpenter",
};

export function characterDisplayName(id: string, name: string): string {
  const recorded = DISPLAY_NAMES[id];
  if (recorded) return recorded;
  const trimmed = name.trim();
  return trimmed || name;
}
