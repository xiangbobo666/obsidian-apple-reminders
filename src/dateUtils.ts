function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/**
 * Formats an ISO timestamp for display in Markdown & Apple Reminders title.
 * - Same year as current year: "MM-DD HH:mm" (or "MM-DD" if date-only)
 * - Different year from current year: "YYYY-MM-DD HH:mm" (or "YYYY-MM-DD")
 */
export function formatSmartDate(
  iso: string | null | undefined,
  hasTime = true,
  refYear: number = new Date().getFullYear()
): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";

  const y = d.getFullYear();
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  const datePart = y === refYear ? `${m}-${day}` : `${y}-${m}-${day}`;
  if (!hasTime) return datePart;
  return `${datePart} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Converts an ISO timestamp to the local "YYYY-MM-DDTHH:mm" format required by <input type="datetime-local">.
 */
export function toDateTimeLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Parses a <input type="datetime-local"> value ("YYYY-MM-DDTHH:mm") as local time into an ISO string.
 */
export function fromDateTimeLocalInput(val: string): string | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const d = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    match[6] ? Number(match[6]) : 0,
    0
  );
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Parses flexible date/time text like:
 *  - "2027-01-05 18:00"
 *  - "11-28 18:00"
 *  - "2027-01-05"
 *  - "11-28"
 */
export function parseFlexibleDate(
  text: string,
  fallbackYear: number = new Date().getFullYear()
): { iso: string; hasTime: boolean } | null {
  const s = text.trim();
  if (!s) return null;

  // YYYY-MM-DD HH:mm (or /)
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hasTime = m[4] !== undefined && m[5] !== undefined;
    const hour = hasTime ? Number(m[4]) : 0;
    const min = hasTime ? Number(m[5]) : 0;
    const d = new Date(year, month - 1, day, hour, min, 0, 0);
    if (d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day) {
      return { iso: d.toISOString(), hasTime };
    }
    return null;
  }

  // MM-DD HH:mm (or /)
  m = s.match(/^(\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    const hasTime = m[3] !== undefined && m[4] !== undefined;
    const hour = hasTime ? Number(m[3]) : 0;
    const min = hasTime ? Number(m[4]) : 0;
    const d = new Date(fallbackYear, month - 1, day, hour, min, 0, 0);
    if (d.getMonth() === month - 1 && d.getDate() === day) {
      return { iso: d.toISOString(), hasTime };
    }
    return null;
  }

  return null;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds the title stored in Apple Reminders by appending "[止 MM-DD HH:mm]" when endAt is set.
 */
export function composeAppleTitle(
  cleanTitle: string,
  endAt: string | null,
  endHasTime: boolean,
  prefix: string
): string {
  const base = cleanTitle.trim();
  if (!endAt) return base;
  const formatted = formatSmartDate(endAt, endHasTime);
  if (!formatted) return base;
  const tag = (prefix || "止").trim();
  return `${base} [${tag} ${formatted}]`;
}

/**
 * Extracts clean title + optional endAt from an Apple Reminders title.
 * Recognizes "[止 ...]" / "[截止 ...]" / custom prefix.
 */
export function parseAppleTitle(
  appleTitle: string,
  prefix: string,
  existingEndAt: string | null
): { title: string; endAt: string | null; endHasTime: boolean } {
  const trimmed = appleTitle.trim();
  const custom = escapeRegExp((prefix || "止").trim());
  const re = new RegExp(`\\s*[\\[【](?:${custom}|止|截止|结束)\\s+([^\\]】]+)[\\]】]\\s*$`);
  const match = trimmed.match(re);
  if (!match) {
    return { title: trimmed, endAt: null, endHasTime: true };
  }

  const fallbackYear = existingEndAt
    ? new Date(existingEndAt).getFullYear()
    : new Date().getFullYear();
  const parsed = parseFlexibleDate(match[1], fallbackYear);
  if (!parsed) {
    return { title: trimmed, endAt: existingEndAt, endHasTime: true };
  }

  const cleanTitle = trimmed.slice(0, match.index).trim();
  return {
    title: cleanTitle || trimmed,
    endAt: parsed.iso,
    endHasTime: parsed.hasTime,
  };
}

/**
 * Minute-level equality check for two ISO timestamps (avoids phantom diffs from seconds/ms).
 */
export function sameMinute(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const da = new Date(a);
  const db = new Date(b);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return a === b;
  return Math.floor(da.getTime() / 60000) === Math.floor(db.getTime() / 60000);
}

export function isOverdue(iso: string | null | undefined, completed: boolean): boolean {
  if (completed || !iso) return false;
  const d = new Date(iso);
  return !Number.isNaN(d.getTime()) && d.getTime() < Date.now();
}

export function makeQuickDate(kind: "plus1h" | "tonight20" | "tonight22" | "tomorrow9" | "tomorrow18" | "plus1hFromBase", baseIso?: string | null): string {
  const now = new Date();
  const d = new Date(now.getTime());
  d.setSeconds(0, 0);

  switch (kind) {
    case "plus1h":
      d.setHours(d.getHours() + 1);
      // Round minutes nicely to nearest 5
      d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5);
      return d.toISOString();
    case "plus1hFromBase": {
      const base = baseIso ? new Date(baseIso) : new Date();
      if (!Number.isNaN(base.getTime())) {
        base.setHours(base.getHours() + 1);
        base.setSeconds(0, 0);
        return base.toISOString();
      }
      d.setHours(d.getHours() + 2);
      return d.toISOString();
    }
    case "tonight20":
      d.setHours(20, 0, 0, 0);
      if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
      return d.toISOString();
    case "tonight22":
      d.setHours(22, 0, 0, 0);
      if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
      return d.toISOString();
    case "tomorrow9":
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d.toISOString();
    case "tomorrow18":
      d.setDate(d.getDate() + 1);
      d.setHours(18, 0, 0, 0);
      return d.toISOString();
  }
}
