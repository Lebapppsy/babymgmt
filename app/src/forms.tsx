import { useMemo, useRef, useState } from "preact/hooks";
import { FOLDERS, localDay, NAMES, safeName, type Item, type Repeat, type Value, type Who } from "../../shared/model";
import { add, all, api, app, me, set, upload } from "./store";
import { Choice, clock, closeSheet, DayPicker, dayLabel, Icon, LEADS, openSheet, Pick, problem, remove, SheetHead, shortDay, Switch, toast, type IconName } from "./ui";

export const WHO: [Who, string][] = [["both", "Both"], ["soho", "Soho"], ["sousou", "Sousou"]];
const REPEATS: [Repeat, string][] = [["", "Once"], ["daily", "Every day"], ["weekly", "Every week"], ["2weeks", "Every 2 weeks"], ["monthly", "Every month"], ["yearly", "Every year"]];

function Actions({ item, name, save, label }: { item?: Item; name?: string; save?: () => void; label?: string }) {
  return (
    <div class="actions">
      {item && <button type="button" class="ghost danger" onClick={() => remove(item, name)}>Delete</button>}
      <button type={save ? "button" : "submit"} class="primary" onClick={save}>{label ?? (item ? "Save" : "Add")}</button>
    </div>
  );
}
/** Saves only what was changed in the form, so it can't undo what the other person changed meanwhile. */
function saveChanges(item: Item, fields: Record<string, Value>) {
  const diff = Object.entries(fields).filter(([k, v]) => (v || v === 0 ? v : null) !== ((item as unknown as Record<string, Value>)[k] ?? null));
  if (diff.length) set(item.id, Object.fromEntries(diff));
}
/** Ticks belong to the day they were made on, so a changed plan starts fresh. */
function untick(item: Item, date: string, repeat: Repeat): Record<string, Value> {
  if ((item.date ?? "") === date && (item.repeat ?? "") === repeat) return {};
  const out: Record<string, Value> = { done: null };
  if ((item.repeat ?? "") !== repeat) for (const k of Object.keys(item)) if (k.startsWith("d:")) out[k] = null;
  return out;
}

export function TaskForm({ item, kind = "todo", day = app.today }: { item?: Item; kind?: "todo" | "buy"; day?: string }) {
  const [f, put] = useState({
    kind: (item?.kind ?? kind) as "todo" | "buy", title: item?.title ?? "", date: item ? item.date ?? "" : day, who: item?.who ?? ("both" as Who),
    repeat: item?.repeat ?? ("" as Repeat), time: item?.time ?? "", note: item?.note ?? "",
  });
  const up = (o: Partial<typeof f>) => put({ ...f, ...o });
  const past = useMemo(() => [...new Set(all("buy").map((b) => b.title!).filter(Boolean))].slice(-300), []);
  const submit = (e: Event) => {
    e.preventDefault();
    const title = f.title.trim();
    if (!title) return;
    const { kind, ...rest } = f;
    const fields = { ...rest, title, note: f.note.trim(), ...(f.date ? {} : { repeat: "", time: "" }) };
    if (item) saveChanges(item, { ...fields, ...untick(item, fields.date, fields.repeat as Repeat) });
    else add(kind, fields);
    closeSheet();
    if (!item) toast(`Added for ${f.date ? dayLabel(f.date).replace(/^To/, "to") : "any day"}`);
  };
  return (
    <form onSubmit={submit}>
      <SheetHead title={item ? "Change" : f.kind === "buy" ? "Something to buy" : "Something to do"} />
      <input class="text big" autofocus={!item} dir="auto" enterkeyhint="done" aria-label="What" placeholder={f.kind === "buy" ? "What do you need?" : "What needs doing?"}
        value={f.title} onInput={(e) => up({ title: e.currentTarget.value })} maxLength={300} list={f.kind === "buy" ? "past" : undefined} />
      <datalist id="past">{past.map((p) => <option key={p} value={p} />)}</datalist>
      <DayPicker value={f.date} onPick={(date) => up({ date })} />
      <Choice label="Who" value={f.who} options={WHO} onPick={(who) => up({ who })} />
      {f.date && <div class="pair">
        <Pick label="Repeat" value={f.repeat} options={REPEATS} onPick={(repeat) => up({ repeat })} />
        <label class="field"><span class="label">Remind at</span><input class="text" type="time" value={f.time} onInput={(e) => up({ time: e.currentTarget.value })} /></label>
      </div>}
      <input class="text" dir="auto" aria-label="Note" placeholder="Note" value={f.note} onInput={(e) => up({ note: e.currentTarget.value })} maxLength={2000} />
      <Actions item={item} />
    </form>
  );
}

export function EventForm({ item, day = app.today }: { item?: Item; day?: string }) {
  const [f, put] = useState({
    title: item?.title ?? "", date: item?.date ?? day, time: item ? item.time ?? "" : "", who: item?.who ?? ("both" as Who),
    remind: item ? item.remind : (60 as number | undefined), gcal: !!item?.gcal, repeat: item?.repeat ?? ("" as Repeat), note: item?.note ?? "",
  });
  const up = (o: Partial<typeof f>) => put({ ...f, ...o });
  const submit = (e: Event) => {
    e.preventDefault();
    const title = f.title.trim();
    if (!title) return;
    const fields = { ...f, title, note: f.note.trim(), remind: f.remind ?? null, gcal: f.gcal || null };
    if (item) saveChanges(item, fields);
    else add("event", fields);
    closeSheet();
    if (f.gcal && !item?.gcal) void googleHint();
    else if (!item) toast(`Added for ${dayLabel(f.date).replace(/^To/, "to")}`);
  };
  return (
    <form onSubmit={submit}>
      <SheetHead title={item ? "Change appointment" : "Appointment"} />
      <input class="text big" autofocus={!item} dir="auto" aria-label="What" placeholder="What is it?" value={f.title} onInput={(e) => up({ title: e.currentTarget.value })} maxLength={300} />
      <DayPicker value={f.date} onPick={(date) => up({ date })} none={false} />
      <div class="field row"><label class="label" for="time">Time</label><input id="time" class="text" type="time" value={f.time} onInput={(e) => up({ time: e.currentTarget.value })} />
        {f.time ? <button type="button" class="ghost" onClick={() => up({ time: "" })}>All day</button> : <span class="hint">Leave empty for all day</span>}</div>
      <Choice label="Who" value={f.who} options={WHO} onPick={(who) => up({ who })} />
      <div class="pair">
        <Pick label="Reminder" value={f.remind} options={LEADS} onPick={(remind) => up({ remind })} />
        <Pick label="Repeat" value={f.repeat} options={REPEATS} onPick={(repeat) => up({ repeat })} />
      </div>
      {!f.time && f.remind !== undefined && <p class="hint">All-day reminders count from 09:00.</p>}
      <input class="text" dir="auto" aria-label="Note" placeholder="Note, such as the address" value={f.note} onInput={(e) => up({ note: e.currentTarget.value })} maxLength={2000} />
      <Switch label="Show in Google Calendar" on={f.gcal} onChange={(gcal) => up({ gcal })} />
      <Actions item={item} />
    </form>
  );
}

export async function googleHint() {
  try {
    const s = await api<{ calendarAt: number }>("GET", "status");
    if (s.calendarAt) toast("Google Calendar will show it next time it checks, usually within a day.");
    else toast({ text: "Connect Google Calendar once to see it there.", action: ["Connect", () => { location.hash = "settings"; }] });
  } catch { /* offline: it still syncs later */ }
}

// ---- Baby

export const LOGS: Record<string, { label: string; icon: IconName; quick: string[] }> = {
  feed: { label: "Feed", icon: "feed", quick: ["Bottle", "Left", "Right", "Solids"] },
  sleep: { label: "Sleep", icon: "sleep", quick: [] },
  diaper: { label: "Diaper", icon: "diaper", quick: ["Wet", "Dirty", "Both"] },
  medicine: { label: "Medicine", icon: "medicine", quick: [] },
};
const atTime = (day: string, time: string) => { const [y, m, d] = day.split("-").map(Number), [h, min] = time.split(":").map(Number); return new Date(y, m - 1, d, h, min).getTime(); };

export function LogForm({ item, type = "feed" }: { item?: Item; type?: string }) {
  const start = item?.at ?? Date.now();
  const [f, put] = useState({
    type: item?.type ?? type, day: localDay(new Date(start)), time: clock(start), end: item?.end ? clock(item.end) : "", note: item?.note ?? "", who: item?.who ?? (me() as Who),
  });
  const up = (o: Partial<typeof f>) => put({ ...f, ...o });
  const kind = LOGS[f.type];
  const quick = f.type === "medicine"
    ? [...new Set(all("log").filter((l) => l.type === "medicine" && l.note).sort((a, b) => b.at - a.at).map((l) => l.note!))].slice(0, 5)
    : kind.quick;
  const submit = (e: Event) => {
    e.preventDefault();
    if (!f.time || !f.day) return;
    let at = atTime(f.day, f.time);
    if (item && at === item.at - (item.at % 60000)) at = item.at; // the minute wasn't changed
    let end: number | null = null;
    if (f.type === "sleep" && f.end) { end = atTime(f.day, f.end); if (end < at) end += 86400000; if (item?.end && end === item.end - (item.end % 60000)) end = item.end; }
    const fields = { type: f.type, at, end, note: f.note.trim(), who: f.who };
    if (item) saveChanges(item, fields); else add("log", fields);
    closeSheet();
  };
  return (
    <form onSubmit={submit}>
      <SheetHead title={item ? "Change" : "Baby log"} />
      <Choice label="What" value={f.type} options={Object.entries(LOGS).map(([k, v]) => [k, v.label])} onPick={(t) => up({ type: t, note: "" })} />
      {quick.length > 0 && <Choice label="Which" value={f.note} options={quick.map((q) => [q, q])} onPick={(note) => up({ note: f.note === note ? "" : note })} />}
      <input class="text" dir="auto" autofocus={!item && f.type === "medicine"} aria-label="Details" value={f.note} onInput={(e) => up({ note: e.currentTarget.value })} maxLength={500}
        placeholder={f.type === "medicine" ? "Which medicine and how much?" : f.type === "feed" ? "Details, such as 120 ml" : "Details"} />
      <div class="pair">
        <label class="field"><span class="label">Day</span><input class="text" type="date" value={f.day} max={app.today} onInput={(e) => up({ day: e.currentTarget.value })} /></label>
        <label class="field"><span class="label">{f.type === "sleep" ? "Fell asleep" : "Time"}</span><input class="text" type="time" value={f.time} onInput={(e) => up({ time: e.currentTarget.value })} /></label>
        {f.type === "sleep" && <label class="field"><span class="label">Woke up</span><input class="text" type="time" value={f.end} onInput={(e) => up({ end: e.currentTarget.value })} /></label>}
      </div>
      <Choice label="Who" value={f.who} options={WHO.slice(1)} onPick={(who) => up({ who })} />
      <Actions item={item} name={kind.label} />
    </form>
  );
}

export const asleep = () => all("log").filter((l) => l.type === "sleep" && !l.end && Date.now() - l.at < 86400000).sort((a, b) => b.at - a.at)[0] as Item | undefined;

/** One tap logs it. The details can follow, or not. */
export function quickLog(type: string) {
  if (type === "medicine") return openSheet(<LogForm type="medicine" />);
  const now = Date.now(), kind = LOGS[type];
  const sleeping = type === "sleep" && asleep();
  if (sleeping) {
    set(sleeping.id, { end: now });
    return toast({ text: `Awake after ${span(now - sleeping.at)}`, action: ["Undo", () => set(sleeping.id, { end: null })] });
  }
  const id = add("log", { type, at: now, who: me() });
  toast({
    text: type === "sleep" ? "Asleep. Tap Sleep again when awake" : `${kind.label} logged`,
    chips: kind.quick.map((q) => [q, () => set(id, { note: q })]),
    action: ["Undo", () => set(id, { x: true })],
  });
}
export function span(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

export function NoteForm({ item }: { item?: Item }) {
  const [text, put] = useState(item?.note ?? "");
  const submit = (e: Event) => {
    e.preventDefault();
    if (!text.trim()) return;
    if (item) saveChanges(item, { note: text.trim() }); else add("note", { note: text.trim() });
    closeSheet();
  };
  return (
    <form onSubmit={submit}>
      <SheetHead title={item ? "Change note" : `Note for ${NAMES[me() === "soho" ? "sousou" : "soho"]}`} />
      <textarea class="text" autofocus dir="auto" rows={4} aria-label="Note" placeholder="How did it go? What should they know?" value={text} maxLength={4000} onInput={(e) => put(e.currentTarget.value)} />
      <Actions item={item} name="Note" />
    </form>
  );
}

// ---- Files

export const folders = () => [...new Set([...FOLDERS, ...all("file").map((f) => f.folder!).filter(Boolean)])];

let picker: HTMLInputElement | null = null;
/** Opens the device's own picker straight away: camera, photos or documents. */
export function pickFiles(folder?: string) {
  picker?.remove();
  picker = Object.assign(document.createElement("input"), { type: "file", multiple: true, hidden: true });
  picker.onchange = () => { const files = [...(picker!.files ?? [])]; if (files.length) openSheet(<UploadForm files={files} folder={folder} />); };
  document.body.append(picker); // an iPhone ignores a picker that isn't on the page
  picker.click();
}

function FolderChoice({ value, onPick }: { value: string; onPick: (f: string) => void }) {
  const known = folders();
  const [fresh, setFresh] = useState(known.includes(value) ? "" : value);
  return (
    <>
      <Choice label="Folder" value={value} options={known.map((f) => [f, f])} onPick={(f) => { setFresh(""); onPick(f); }} />
      <input class="text" aria-label="New folder" placeholder="Or a new folder" value={fresh} maxLength={60}
        onInput={(e) => { setFresh(e.currentTarget.value); onPick(safeName(e.currentTarget.value) || FOLDERS[0]); }} />
    </>
  );
}

function UploadForm({ files, folder }: { files: File[]; folder?: string }) {
  const pictures = files.every((f) => /^(image|video)\//.test(f.type));
  const [to, setTo] = useState(folder ?? (pictures ? "Photos" : "Home"));
  return (
    <form onSubmit={(e) => { e.preventDefault(); upload(files, to); closeSheet(); location.hash = "files"; }}>
      <SheetHead title={files.length === 1 ? "Where should it go?" : `Where should these ${files.length} go?`} />
      <p class="hint" dir="auto">{files.slice(0, 3).map((f) => f.name).join(", ")}{files.length > 3 ? ` and ${files.length - 3} more` : ""}</p>
      <FolderChoice value={to} onPick={setTo} />
      <Actions label={`Save to ${to}`} />
    </form>
  );
}

export function FileSheet({ item, url }: { item: Item; url: string }) {
  const [name, setName] = useState(item.title ?? "");
  const [folder, setFolder] = useState(item.folder ?? "Home");
  const [sharing, setSharing] = useState(false);
  const ready = useRef<File | undefined>(undefined);
  const type = item.type ?? "";
  const share = async () => {
    try {
      if (!ready.current) {
        setSharing(true);
        const blob = await (await fetch(url)).blob();
        ready.current = new File([blob], item.title ?? "file", { type });
      }
      setSharing(false);
      await navigator.share({ files: [ready.current] });
    } catch (e) {
      setSharing(false);
      const err = (e as Error).name;
      // Phones only allow sharing right after a tap, and a big download can take too long.
      if (err === "NotAllowedError") toast("Ready. Tap Share again.");
      else if (err !== "AbortError") problem("This file can't be shared from here. Use Download instead.");
    }
  };
  const save = () => {
    const title = safeName(name);
    if (title) saveChanges(item, { title, folder });
    closeSheet();
  };
  const show = item.type?.startsWith("image/") ? <a href={url} target="_blank" rel="noopener"><img class="preview" src={url} alt={item.title} /></a>
    : type.startsWith("video/") ? <video class="preview" src={url} controls playsInline /> : type.startsWith("audio/") ? <audio class="preview" src={url} controls /> : null;
  return (
    <div class="stack">
      <SheetHead title={item.title ?? "File"} />
      {show}
      <p class="hint">{item.folder}, added by {NAMES[item.by]} on {shortDay(localDay(new Date(item.at)))}{item.size ? `, ${size(item.size)}` : ""}</p>
      <div class="actions">
        <a class="primary" href={url} target="_blank" rel="noopener">Open</a>
        {"share" in navigator && <button class="ghost" onClick={share}>{sharing ? "Getting it..." : "Share"}</button>}
        <a class="ghost" href={`${url}&save=1`} download={item.title}>Download</a>
      </div>
      <details>
        <summary>Rename, move or delete</summary>
        <div class="stack">
          <input class="text" dir="auto" aria-label="Name" value={name} maxLength={120} onInput={(e) => setName(e.currentTarget.value)} />
          <FolderChoice value={folder} onPick={setFolder} />
          <Actions item={item} save={save} />
        </div>
      </details>
    </div>
  );
}
export async function openFile(item: Item) {
  try { openSheet(<FileSheet item={item} url={(await api<{ url: string }>("GET", `file/${item.id}`)).url} />); } catch (e) { problem(e); }
}
export const size = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);

// ---- The + button

export function AddMenu({ day }: { day: string }) {
  const rows: [IconName, string, string, () => void][] = [
    ["lists", "Something to do", "Chores and errands", () => openSheet(<TaskForm key="do" kind="todo" day={day} />)],
    ["lists", "Something to buy", "Shared shopping list", () => openSheet(<TaskForm key="buy" kind="buy" day={day} />)],
    ["calendar", "Appointment", "With the option to show it in Google", () => openSheet(<EventForm day={day} />)],
    ["baby", "Baby log", "Feed, sleep, diaper, medicine", () => openSheet(<LogForm />)],
    ["files", "Photo or document", "Saved to Koofr", () => { closeSheet(); pickFiles(); }],
  ];
  return (
    <div>
      <SheetHead title="Add something" />
      <div class="menu">
        {rows.map(([icon, title, sub, run]) => <button key={title} onClick={run}><Icon name={icon} /><span><b>{title}</b><small>{sub}</small></span></button>)}
      </div>
    </div>
  );
}
