// The data both the app and the server understand, and the day and repeat rules they share.

export type Person = "soho" | "sousou";
export type Who = Person | "both";
export type Kind = "todo" | "buy" | "event" | "log" | "note" | "file";
export type Repeat = "" | "daily" | "weekly" | "2weeks" | "monthly" | "yearly";
export type Value = string | number | boolean | null;

/**
 * One flat record. Changes are sent field by field, so two people editing different parts
 * of the same item never overwrite each other. Ticks on repeating items are one field per
 * day ("d:2026-12-28"), for the same reason.
 */
export interface Item {
  id: string;
  kind: Kind;
  at: number; // created (for logs: when it happened)
  by: Person;
  title?: string;
  note?: string;
  who?: Who;
  date?: string; // YYYY-MM-DD; missing means "any day"
  time?: string; // HH:MM
  repeat?: Repeat;
  done?: string; // the day it was ticked, for items that do not repeat
  remind?: number; // minutes before, appointments only
  gcal?: boolean;
  type?: string; // logs: feed, sleep, diaper, medicine. files: content type
  end?: number; // sleep: when it ended
  folder?: string;
  size?: number;
  path?: string; // files: place in Koofr, set by the server only
  x?: boolean; // deleted
  [day: `d:${string}`]: boolean | undefined;
}
export interface Row { rev: number; item: Item }
export interface Op { id: string; set: Record<string, Value> }
export interface SyncResult { rev: number; epoch: string; full: boolean; rows: Row[]; tz: string; person: Person }

export const KINDS: Kind[] = ["todo", "buy", "event", "log", "note", "file"];
export const FOLDERS = ["Photos", "Medical", "IDs and papers", "Receipts", "Home"];
export const NAMES: Record<Who, string> = { soho: "Soho", sousou: "Sousou", both: "Both" };

export function applyOp(item: Item | undefined, op: Op): Item {
  const next: Record<string, unknown> = { ...(item ?? { id: op.id }) };
  for (const [k, v] of Object.entries(op.set)) {
    if (v === null || v === "") delete next[k];
    else next[k] = v;
  }
  return next as unknown as Item;
}

// ---- Days. A day is a plain "YYYY-MM-DD", so time zones can't shift it.

const DAY = 86400000;
const pad = (n: number) => String(n).padStart(2, "0");
const num = (d: string) => Date.parse(d + "T00:00:00Z") / DAY;
const fromNum = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

export const isDay = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d\d-\d\d$/.test(d) && !isNaN(num(d));
export const addDays = (d: string, n: number) => fromNum(num(d) + n);
export const daysBetween = (a: string, b: string) => num(b) - num(a);
export const localDay = (t = new Date()) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
/** 0 is Monday. */
export const weekday = (d: string) => (num(d) + 3) % 7;

function addMonths(d: string, n: number): string {
  const [y, m, day] = d.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0));
  return `${last.getUTCFullYear()}-${pad(last.getUTCMonth() + 1)}-${pad(Math.min(day, last.getUTCDate()))}`;
}

function nth(start: string, repeat: Repeat, n: number): string {
  if (repeat === "monthly") return addMonths(start, n);
  if (repeat === "yearly") return addMonths(start, n * 12);
  return addDays(start, n * (repeat === "daily" ? 1 : repeat === "weekly" ? 7 : 14));
}

/** The first day the item falls on, on or after `from`. */
export function nextOn(item: Item, from: string): string | undefined {
  const start = item.date;
  if (!start) return;
  if (start >= from) return start;
  if (!item.repeat) return;
  const step = { daily: 1, weekly: 7, "2weeks": 14, monthly: 31, yearly: 366 }[item.repeat];
  for (let n = Math.floor(daysBetween(start, from) / step); ; n++) {
    const d = nth(start, item.repeat, n);
    if (d >= from) return d;
  }
}
export const fallsOn = (item: Item, day: string) => nextOn(item, day) === day;

/** The last day the item fell on, strictly before `day`. */
export function lastBefore(item: Item, day: string): string | undefined {
  if (!item.date || item.date >= day) return;
  if (!item.repeat) return item.date;
  const span = { daily: 1, weekly: 7, "2weeks": 14, monthly: 31, yearly: 366 }[item.repeat];
  let d = nextOn(item, addDays(day, -span));
  while (d) {
    const n = nextOn(item, addDays(d, 1));
    if (!n || n >= day) break;
    d = n;
  }
  return d && d < day ? d : item.date;
}

// ---- To do and to buy

export interface Task { item: Item; day?: string; done: boolean; late: boolean }

export const isDone = (item: Item, day?: string) => (item.repeat && day ? !!item[`d:${day}`] : !!item.done);

/** What a task looks like on a given day, or nothing if it isn't there that day. */
export function taskOn(item: Item, day: string, today: string): Task | undefined {
  if (!item.date) return item.done === day ? { item, done: true, late: false } : undefined;
  if (!item.repeat) {
    // Unfinished things from earlier days move to today, so nothing gets lost.
    const late = !item.done && item.date < today;
    const shown = item.done && item.date < item.done ? item.done : late ? today : item.date;
    return shown === day ? { item, day: item.date, done: !!item.done, late } : undefined;
  }
  if (fallsOn(item, day)) {
    const done = isDone(item, day);
    return day >= today || done ? { item, day, done, late: false } : undefined;
  }
  if (day === today && item.repeat !== "daily") {
    const missed = lastBefore(item, today);
    if (missed && !isDone(item, missed)) return { item, day: missed, done: false, late: true };
  }
}

/** The one line a task gets in the full list: what is due next. */
export function taskNext(item: Item, today: string): Task | undefined {
  if (!item.date || !item.repeat) {
    if (item.done && item.done !== today) return;
    return { item, day: item.date, done: !!item.done, late: !item.done && !!item.date && item.date < today };
  }
  return taskOn(item, today, today) ?? { item, day: nextOn(item, today), done: false, late: false };
}

export function tick(task: Task, today: string): Op {
  const { item, day, done } = task;
  if (item.repeat && day) return { id: item.id, set: { [`d:${day}`]: done ? null : true } };
  return { id: item.id, set: { done: done ? null : today } };
}

// ---- Clock times in the home's time zone

const formats = new Map<string, Intl.DateTimeFormat>();
function wall(ms: number, tz: string): string {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    formats.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export const dayIn = (ms: number, tz: string) => wall(ms, tz).slice(0, 10);
export const timeIn = (ms: number, tz: string) => wall(ms, tz).slice(11);
export function toUtc(day: string, time: string, tz: string): number {
  const want = Date.parse(`${day}T${time}:00Z`);
  let t = want;
  for (let i = 0; i < 2; i++) t += want - Date.parse(wall(t, tz) + ":00Z");
  return t;
}

export interface Reminder { at: number; item: Item; day: string }

/** The first reminder of this item strictly after `after`. */
export function nextReminder(item: Item, after: number, tz: string): Reminder | undefined {
  if (item.x || !item.date) return;
  let before = 0;
  if (item.kind === "event") {
    if (item.remind === undefined) return;
    before = item.remind;
  } else if ((item.kind !== "todo" && item.kind !== "buy") || !item.time) return;
  let day = nextOn(item, addDays(dayIn(after, tz), -1));
  for (let i = 0; day && i < 6; i++) {
    const at = toUtc(day, item.time ?? "09:00", tz) - before * 60000;
    if (at > after && !(item.kind !== "event" && isDone(item, day))) return { at, item, day };
    if (!item.repeat) return;
    day = nextOn(item, addDays(day, 1));
  }
}

export const safeName = (s: string) =>
  s.normalize("NFC").replace(/[\/\\:*?"<>|\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 120).trim();
