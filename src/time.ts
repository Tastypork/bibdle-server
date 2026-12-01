const ZONE = "America/Los_Angeles";

type Parts = {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
};

function parts(date: Date, timeZone: string): Parts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return map as Parts;
}

/** Offset of `timeZone` at `date`, in milliseconds (LA is negative). */
export function timeZoneOffsetMs(date: Date, timeZone = ZONE): number {
  const part = parts(date, timeZone);
  let hour = Number(part.hour);
  if (hour === 24) hour = 0;
  const asUtc = Date.UTC(
    Number(part.year),
    Number(part.month) - 1,
    Number(part.day),
    hour,
    Number(part.minute),
    Number(part.second),
  );
  return asUtc - date.getTime();
}

export function laDateString(date: Date): string {
  const part = parts(date, ZONE);
  return `${part.year}-${part.month}-${part.day}`;
}

export function laHour(date: Date): number {
  const hour = Number(parts(date, ZONE).hour);
  return hour === 24 ? 0 : hour;
}

export function addDays(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
}

/** UTC instant of 00:00 on a Pacific calendar date. DST-safe for midnight. */
export function laMidnightUtc(isoDate: string): Date {
  const [year, month, day] = isoDate.split("-").map(Number);
  let utc = Date.UTC(year, month - 1, day, 0, 0, 0);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const offset = timeZoneOffsetMs(new Date(utc), ZONE);
    utc = Date.UTC(year, month - 1, day, 0, 0, 0) - offset;
  }
  return new Date(utc);
}

export function nextLaMidnightUtc(now: Date): Date {
  return laMidnightUtc(addDays(laDateString(now), 1));
}

export function weekdayUtc(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Monday-start week containing the Pacific date, inclusive. */
export function pacificWeek(iso: string): { start: string; end: string } {
  const sinceMonday = (weekdayUtc(iso) + 6) % 7;
  const start = addDays(iso, -sinceMonday);
  return { start, end: addDays(start, 6) };
}

export function pacificMonth(iso: string): { start: string; end: string } {
  const start = `${iso.slice(0, 7)}-01`;
  const [year, month] = start.split("-").map(Number);
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return { start, end: addDays(next, -1) };
}

export function compareIso(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
