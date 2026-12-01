export const ERAS = [
  "Creation and early world",
  "Patriarchs",
  "Exodus and wilderness",
  "Conquest and judges",
  "United kingdom",
  "Divided kingdom",
  "Exile and return",
  "Life of Jesus",
  "Early church",
] as const;

export type Era = (typeof ERAS)[number];

export const ROLES = [
  "Patriarch",
  "Matriarch",
  "Prophet",
  "Prophetess",
  "King",
  "Queen",
  "Judge",
  "Priest",
  "Apostle",
  "Disciple",
  "Shepherd",
  "Warrior",
  "Leader",
  "Wife",
  "Mother",
  "Messiah",
  "Tax Collector",
  "Fisherman",
  "Missionary",
  "Ruler (non-Israelite)",
  "Official",
  "Servant",
  "Craftsman",
  "Other",
  "Family line",
] as const;

const ISRAELITE = new Set([
  "israelite, tribe not stated",
  "israelite",
  "israel",
  "reuben",
  "simeon",
  "levi",
  "judah",
  "dan",
  "naphtali",
  "gad",
  "asher",
  "issachar",
  "zebulun",
  "benjamin",
  "joseph",
  "manasseh",
  "ephraim",
  "jew",
]);

export function isIsraelite(value: string): boolean {
  return ISRAELITE.has(value.trim().toLowerCase());
}

export function eraIndex(value: string | null | undefined): number {
  if (!value) return -1;
  return ERAS.indexOf(value as Era);
}

export function canonicalRole(value: string): string | undefined {
  return ROLES.find((role) => role.toLowerCase() === value.trim().toLowerCase());
}

export function canonicalEra(value: string): Era | undefined {
  return ERAS.find((era) => era.toLowerCase() === value.trim().toLowerCase());
}
