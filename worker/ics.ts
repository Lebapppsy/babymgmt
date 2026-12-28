import { dayIn, timeIn, toUtc, addDays, NAMES, type Item } from "../shared/model";

const RULE = { daily: "FREQ=DAILY", weekly: "FREQ=WEEKLY", "2weeks": "FREQ=WEEKLY;INTERVAL=2", monthly: "FREQ=MONTHLY", yearly: "FREQ=YEARLY" };
const text = (s: string) => s.replace(/([\\;,])/g, "\\$1").replace(/\r?\n/g, "\\n");
const compact = (s: string) => s.replace(/[-:]/g, "");
const utc = (ms: number) => compact(new Date(ms).toISOString().slice(0, 19)) + "Z";

/** Lines may hold 75 bytes; longer ones continue on the next line after a space. */
function fold(line: string): string {
  const enc = new TextEncoder();
  let out = "", size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > 73) { out += "\r\n "; size = 0; }
    out += ch; size += n;
  }
  return out;
}

export function calendar(items: Iterable<Item>, tz: string): string {
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Home and baby//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Home and baby", `X-WR-TIMEZONE:${tz}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H",
  ];
  for (const e of items) {
    if (e.kind !== "event" || !e.gcal || e.x || !e.date) continue;
    lines.push("BEGIN:VEVENT", `UID:${e.id}@home-and-baby`, `DTSTAMP:${utc(e.at)}`);
    if (!e.time) {
      lines.push(`DTSTART;VALUE=DATE:${compact(e.date)}`, `DTEND;VALUE=DATE:${compact(addDays(e.date, 1))}`);
    } else {
      const start = toUtc(e.date, e.time, tz), end = start + 3600000;
      // Repeats follow the clock at home, so they need the time zone, not UTC.
      const at = (ms: number) => e.repeat ? `;TZID=${tz}:${compact(dayIn(ms, tz))}T${compact(timeIn(ms, tz))}00` : `:${utc(ms)}`;
      lines.push(`DTSTART${at(start)}`, `DTEND${at(end)}`);
    }
    if (e.repeat) {
      const d = Number(e.date.slice(8));
      const days = e.repeat === "monthly" && d > 28 ? `;BYMONTHDAY=${[28, 29, 30, 31].filter((n) => n <= d).join(",")};BYSETPOS=-1` : "";
      lines.push(`RRULE:${RULE[e.repeat]}${days}`);
    }
    lines.push(`SUMMARY:${text(e.title ?? "Appointment")}`);
    const about = [e.note, e.who && e.who !== "both" ? `For ${NAMES[e.who]}` : ""].filter(Boolean).join("\n");
    if (about) lines.push(`DESCRIPTION:${text(about)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
