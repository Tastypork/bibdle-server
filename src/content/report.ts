type Bucket = { count: number; ids: string[] };

function codeFor(problem: string): string {
  if (problem.includes("same-name label on ")) return "shared_label";
  if (problem.includes("label is not unique on ")) return "duplicate_label";
  if (problem.includes("not an exact substring of the canonical KJV")) return "scripture_mismatch";
  if (problem.includes("does not equal the referenced verses")) return "verse_text";
  if (problem.includes("unknown or a verse in the range is missing")) return "unknown_ref";
  if (problem.includes("not an exact substring of Gutenberg")) return "pg100_mismatch";
  if (problem.includes("split")) return "split";
  if (problem.includes("lines must")) return "lines";
  if (problem.includes("missing from the guess list")) return "guess_list";
  if (problem.includes("outside the character pool")) return "outside_pool";
  if (problem.includes("within 7 days")) return "repeat_gap";
  if (problem.includes("shares a character")) return "same_day";
  if (problem.includes("classic cycle")) return "classic_cycle";
  if (problem.includes("psalm title")) return "psalm_title";
  if (problem.includes("Duplicate puzzle ids")) return "duplicate_id";
  if (problem.includes("Duplicate schedule date")) return "duplicate_date";
  if (problem.includes("under the minimum")) return "horizon";
  if (problem.includes("trivia names the answer")) return "trivia_name";
  if (problem.includes("trivia must")) return "trivia";
  if (problem.includes("trivia")) return "trivia";
  if (problem.includes("quote speaker shares the book name")) return "quote_pool";
  return "other";
}

function idsFor(problem: string, code: string): string[] {
  const shared = problem.match(/(?:same-name label|label is not unique) on (.+)$/);
  if (shared) return shared[1].split(",").map((id) => id.trim()).filter(Boolean);
  if (code === "duplicate_id" || code === "horizon" || code === "other") return [];
  const leading = problem.match(/^(\S+)/)?.[1] ?? "";
  return /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(leading) ? [leading] : [];
}

/** Codes, ids, and counts only. Passage text and answer names are left out. */
export function formatContentReport(problems: string[]): string {
  const buckets = new Map<string, Bucket>();
  for (const problem of problems) {
    const code = codeFor(problem);
    const bucket = buckets.get(code) ?? { count: 0, ids: [] };
    bucket.count += 1;
    for (const id of idsFor(problem, code)) {
      if (!bucket.ids.includes(id)) bucket.ids.push(id);
    }
    buckets.set(code, bucket);
  }
  const lines = [...buckets.entries()].map(([code, bucket]) => {
    const count = bucket.ids.length > 0 ? bucket.ids.length : bucket.count;
    return [code, String(count), ...bucket.ids].join(" ");
  });
  lines.push(`${problems.length} errors`);
  return lines.join("\n");
}
