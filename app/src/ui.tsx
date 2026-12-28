import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { addDays, daysBetween, NAMES, weekday, type Item, type Repeat, type Who } from "../../shared/model";
import { app, set } from "./store";

const PATHS = {
  today: "M4 11 12 4l8 7v9h-5v-6H9v6H4z",
  lists: "M4 6l1.5 1.500L8 5M4 12l1.500 1.500L8 11M4 18l1.500 1.500L8 17M12 6h8M12 12h8M12 18h8",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  baby: "M12 5a7.500 7.500 0 1 0 0 15 7.500 7.500 0 0 0 0-15zM12 5c-.5-2 2-3 3-1.500M9.500 12v.5M14.500 12v.5M9.500 15.500c1.500 1.500 3.500 1.500 5 0",
  files: "M3 6h7l2 2.500h9V19H3z",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.800v4.400M9 14.800v4.400",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  down: "M6 9l6 6 6-6",
  left: "M15 6l-6 6 6 6",
  right: "M9 6l6 6-6 6",
  upload: "M12 16V4M7 9l5-5 5 5M5 20h14",
  tick: "M5 12.500 10 17l9-10",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 4M15 9.500v.5",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  feed: "M9 3h6M10 3v3M14 3v3M8 9c0-2 1-3 2-3h4c1 0 2 1 2 3v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2zM8 13h3M8 17h3",
  sleep: "M20 14.500A8 8 0 1 1 9.500 4a6.500 6.500 0 0 0 10.500 10.500z",
  diaper: "M3 7h18v3c-4 0-6 3-6 7H9c0-4-2-7-6-7zM3 10h18",
  medicine: "M8.500 20.500a5 5 0 0 1-5-5c0-1.300.5-2.500 1.500-3.500l7-7a5 5 0 0 1 7 7l-7 7a5 5 0 0 1-3.500 1.500zM8.500 8.500l7 7",
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, size = 22, width = 1.8 }: { name: IconName; size?: number; width?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={width} stroke-linecap="round" stroke-linejoin="round">
    <path d={PATHS[name]} />
  </svg>
);

// ---- Words

const fmt = (opts: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts });
  return (day: string) => f.format(new Date(day + "T00:00:00Z"));
};
const dayMonth = fmt({ day: "numeric", month: "long" });
export const shortDay = fmt({ day: "numeric", month: "short" });
export const monthName = fmt({ month: "long" });
const weekdayName = fmt({ weekday: "long" });
export const longDay = (day: string) => `${weekdayName(day)}, ${dayMonth(day)}`;
export const clock = (ms: number) => { const t = new Date(ms); return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; };

export function dayLabel(day: string): string {
  const n = daysBetween(app.today, day);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n === -1) return "Yesterday";
  if (n > 1 && n < 7) return weekdayName(day);
  return shortDay(day) + (day.slice(0, 4) === app.today.slice(0, 4) ? "" : ` ${day.slice(0, 4)}`);
}
export const lateLabel = (day: string) => (daysBetween(day, app.today) < 7 ? `From ${dayLabel(day) === "Yesterday" ? "yesterday" : weekdayName(day)}` : `From ${shortDay(day)}`);

export function repeatLabel(item: Pick<Item, "repeat" | "date">): string {
  switch (item.repeat as Repeat | undefined) {
    case "daily": return "Every day";
    case "weekly": return item.date ? `Every ${weekdayName(item.date)}` : "Every week";
    case "2weeks": return "Every 2 weeks";
    case "monthly": return "Every month";
    case "yearly": return "Every year";
    default: return "";
  }
}
export const LEADS: [number | undefined, string][] = [[undefined, "None"], [0, "On time"], [15, "15 min before"], [60, "1 hour before"], [180, "3 hours before"], [1440, "1 day before"]];
export function remindLabel(e: Item): string {
  const lead = LEADS.find(([m]) => m === e.remind)?.[1];
  if (e.remind === undefined || !lead) return "";
  const whom = !e.who || e.who === "both" ? "you both" : NAMES[e.who];
  return `Reminds ${whom} ${lead.toLowerCase()}`;
}
export const lowerFirst = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);
export const nextWho = (w?: Who): Who => ({ soho: "sousou", sousou: "both", both: "soho" } as const)[w ?? "both"];
export function ago(ms: number): string {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h${m < 360 && m % 60 ? ` ${m % 60} min` : ""} ago`;
  return `${Math.round(m / 1440)} days ago`;
}

// ---- Pieces

export function Pill({ item }: { item: Item }) {
  const who = item.who ?? "both";
  return (
    <button class="pillbtn" aria-label={`${NAMES[who]}. Tap to change who it is for`} onClick={() => set(item.id, { who: nextWho(who) })}>
      <span class={`pill ${who}`}>{NAMES[who]}</span>
    </button>
  );
}
export const Tag = ({ who }: { who?: Who }) => <span class={`pill ${who ?? "both"}`}>{NAMES[who ?? "both"]}</span>;

export function Choice<T extends string | number | undefined>({ label, value, options, onPick }: {
  label: string; value: T; options: [T, string][]; onPick: (v: T) => void;
}) {
  return (
    <div class="field" role="group" aria-label={label}>
      <span class="label">{label}</span>
      <div class="chips">
        {options.map(([v, text]) => (
          <button type="button" key={String(v)} class="chip" aria-pressed={v === value} onClick={() => onPick(v)}>{text}</button>
        ))}
      </div>
    </div>
  );
}

/** For settings most people leave alone: one line instead of a row of buttons. */
export function Pick<T extends string | number | undefined>({ label, value, options, onPick }: {
  label: string; value: T; options: [T, string][]; onPick: (v: T) => void;
}) {
  return (
    <label class="field"><span class="label">{label}</span>
      <select class="text" value={options.findIndex(([v]) => v === value)} onChange={(e) => onPick(options[Number(e.currentTarget.value)][0])}>
        {options.map(([, text], i) => <option key={text} value={i}>{text}</option>)}
      </select>
    </label>
  );
}

export function DayPicker({ value, onPick, none = true }: { value: string; onPick: (d: string) => void; none?: boolean }) {
  const quick: [string, string][] = [[app.today, "Today"], [addDays(app.today, 1), "Tomorrow"], [addDays(app.today, 7 - weekday(app.today)), "Next Monday"]];
  if (none) quick.push(["", "Any day"]);
  const other = value && !quick.some(([d]) => d === value);
  return (
    <div class="field" role="group" aria-label="Day">
      <span class="label">Day</span>
      <div class="chips">
        {quick.filter(([d], i) => quick.findIndex(([x]) => x === d) === i).map(([d, text]) => (
          <button type="button" key={text} class="chip" aria-pressed={d === value} onClick={() => onPick(d)}>{text}</button>
        ))}
        <label class={`chip date ${other ? "on" : ""}`}>
          <span>{other ? dayLabel(value) : "Pick a day"}</span>
          <input type="date" aria-label="Pick a day" value={value} onClick={(e) => { try { e.currentTarget.showPicker(); } catch { /* opens by itself */ } }}
            onChange={(e) => { if (e.currentTarget.value) onPick(e.currentTarget.value); }} />
        </label>
      </div>
    </div>
  );
}

export function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return <button type="button" class="switchrow" role="switch" aria-checked={on} onClick={() => onChange(!on)}><span>{label}</span><i class="switch" /></button>;
}

// ---- Sheets and messages

let showSheet: (s: ComponentChildren) => void = () => {};
export const openSheet = (s: ComponentChildren) => showSheet(s);
export const closeSheet = () => showSheet(null);

export function SheetHost() {
  const [content, setContent] = useState<{ body: ComponentChildren; n: number } | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let n = 0;
    showSheet = (body) => setContent(body ? { body, n: ++n } : null);
    const vv = window.visualViewport;
    // Keeps the sheet above the on-screen keyboard.
    const fit = () => document.documentElement.style.setProperty("--kb", `${Math.max(0, innerHeight - vv!.height - vv!.offsetTop)}px`);
    vv?.addEventListener("resize", fit);
    vv?.addEventListener("scroll", fit);
  }, []);
  useEffect(() => {
    if (content && !ref.current?.open) ref.current?.showModal();
    ref.current?.scrollTo(0, 0);
  }, [content]);
  if (!content) return null;
  return (
    <dialog ref={ref} class="sheet" onClose={closeSheet} onClick={(e) => { if (e.target === ref.current) closeSheet(); }}>
      <div class="sheetbody" key={content.n}>{content.body}</div>
    </dialog>
  );
}
export const SheetHead = ({ title }: { title: string }) => (
  <div class="sheethead"><h2>{title}</h2><button class="round" aria-label="Close" onClick={closeSheet}><Icon name="close" /></button></div>
);

interface Message { text: string; action?: [string, () => void]; chips?: [string, () => void][] }
let showToast: (m: Message | null) => void = () => {};
export const toast = (m: Message | string) => showToast(typeof m === "string" ? { text: m } : m);
export const problem = (e: unknown) => toast(e instanceof Error ? e.message : String(e));

export function ToastHost() {
  const [m, setM] = useState<Message | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    showToast = (msg) => {
      clearTimeout(timer.current);
      setM(msg);
      if (msg) timer.current = setTimeout(() => setM(null), msg.chips ? 9000 : msg.action ? 7000 : 4500);
    };
  }, []);
  return (
    <div class="toasts" role="status">
      {m && (
        <div class="toast">
          <span>{m.text}</span>
          {m.chips?.map(([t, run]) => <button key={t} class="on" onClick={() => { run(); setM(null); }}>{t}</button>)}
          {m.action && <button onClick={() => { m.action![1](); setM(null); }}>{m.action[0]}</button>}
        </div>
      )}
    </div>
  );
}

export function remove(item: Item, name = item.title ?? "Entry") {
  set(item.id, { x: true });
  closeSheet();
  toast({ text: `${name} deleted`, action: ["Undo", () => set(item.id, { x: null })] });
}
