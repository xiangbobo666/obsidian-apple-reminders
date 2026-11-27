import { formatSmartDate } from "./dateUtils";
import { ReminderRecord } from "./types";

export const MARKER_REMIND = "🔔";
export const MARKER_END = "🏁";
export const MARKER_CREATED = "➕";
export const MARKER_DONE = "✅";

export const REM_ID_REGEX = /%%rem:([a-zA-Z0-9_-]+)%%/;
const DATE_VALUE_PATTERN = `(?:\\d{4}-)?\\d{1,2}-\\d{1,2}(?:\\s+\\d{1,2}:\\d{2})?`;

export const TOKEN_REGEX = new RegExp(
  `(${MARKER_REMIND}|${MARKER_END}|${MARKER_CREATED}|${MARKER_DONE})\\s*(${DATE_VALUE_PATTERN})`,
  "gu"
);

export interface ParsedTaskLine {
  indent: string;
  bullet: string;
  checked: boolean;
  shortId: string | null;
  cleanTitle: string;
  remindText: string | null;
  endText: string | null;
  createdText: string | null;
  completedText: string | null;
}

export function generateShortId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Formats a ReminderRecord into a clean, readable Markdown task line.
 * Example (uncompleted):
 *   - [ ] 提交项目方案 🔔 11-28 09:00 🏁 11-28 18:00 ➕ 11-27 22:45 %%rem:a1b2c3d4%%
 * Example (completed):
 *   - [x] 提交项目方案 🔔 11-28 09:00 🏁 11-28 18:00 ➕ 11-27 22:45 ✅ 11-28 17:30 %%rem:a1b2c3d4%%
 */
export function formatTaskLine(
  record: ReminderRecord,
  options: {
    indent?: string;
    bullet?: string;
    showCreatedTime?: boolean;
    refYear?: number;
  } = {}
): string {
  const indent = options.indent ?? "";
  const bullet = options.bullet ?? "-";
  const showCreated = options.showCreatedTime ?? true;
  const refYear = options.refYear ?? new Date().getFullYear();

  const check = record.completed ? "x" : " ";
  const parts: string[] = [`${indent}${bullet} [${check}] ${record.title.trim()}`];

  if (record.remindAt) {
    const formatted = formatSmartDate(record.remindAt, record.remindHasTime, refYear);
    if (formatted) parts.push(`${MARKER_REMIND} ${formatted}`);
  }

  // Always preserve planned end time even after completion
  if (record.endAt) {
    const formatted = formatSmartDate(record.endAt, record.endHasTime, refYear);
    if (formatted) parts.push(`${MARKER_END} ${formatted}`);
  }

  if (showCreated && record.createdAt) {
    const formatted = formatSmartDate(record.createdAt, true, refYear);
    if (formatted) parts.push(`${MARKER_CREATED} ${formatted}`);
  }

  // Add actual completion time when completed
  if (record.completed && record.completedAt) {
    const formatted = formatSmartDate(record.completedAt, true, refYear);
    if (formatted) parts.push(`${MARKER_DONE} ${formatted}`);
  }

  parts.push(`%%rem:${record.shortId}%%`);
  return parts.join(" ");
}

/**
 * Parses a Markdown line to extract task checkbox, reminder ID, clean title, and inline date markers.
 */
export function parseTaskLine(line: string): ParsedTaskLine | null {
  const m = line.match(/^(\s*)([-*+])\s+\[([ xX])\]\s+(.*)$/);
  if (!m) return null;

  const indent = m[1];
  const bullet = m[2];
  const checked = m[3].toLowerCase() === "x";
  let body = m[4];

  let shortId: string | null = null;
  const idMatch = body.match(REM_ID_REGEX);
  if (idMatch) {
    shortId = idMatch[1];
    body = body.replace(REM_ID_REGEX, "").trim();
  }

  let remindText: string | null = null;
  let endText: string | null = null;
  let createdText: string | null = null;
  let completedText: string | null = null;

  const tokenRe = new RegExp(TOKEN_REGEX.source, "gu");
  let tokenMatch: RegExpExecArray | null;
  while ((tokenMatch = tokenRe.exec(body)) !== null) {
    const icon = tokenMatch[1];
    const val = tokenMatch[2].trim();
    if (icon === MARKER_REMIND) remindText = val;
    else if (icon === MARKER_END) endText = val;
    else if (icon === MARKER_CREATED) createdText = val;
    else if (icon === MARKER_DONE) completedText = val;
  }

  const cleanTitle = body
    .replace(new RegExp(TOKEN_REGEX.source, "gu"), "")
    .replace(/\s{2,}/g, " ")
    .trim();

  return {
    indent,
    bullet,
    checked,
    shortId,
    cleanTitle,
    remindText,
    endText,
    createdText,
    completedText,
  };
}

export function extractShortIdFromLine(line: string): string | null {
  const m = line.match(REM_ID_REGEX);
  return m ? m[1] : null;
}
