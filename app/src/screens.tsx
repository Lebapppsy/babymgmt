import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { addDays, dayIn, fallsOn, localDay, NAMES, taskNext, taskOn, tick, weekday, type Item, type Task, type Who } from "../../shared/model";
import { add, all, app, apply, dropUpload, me, retryUpload, set, uploads } from "./store";
import { ago, clock, dayLabel, Icon, lateLabel, longDay, lowerFirst, monthName, openSheet, Pill, remindLabel, repeatLabel, shortDay, Switch, Tag } from "./ui";
import { asleep, EventForm, folders, googleHint, LogForm, LOGS, NoteForm, openFile, pickFiles, quickLog, span, TaskForm } from "./forms";
import { DeviceHint } from "./settings";

// ---- Rows shared by the screens

export function TaskRow({ task, showDay }: { task: Task; showDay?: boolean }) {
  const { item, day, done, late } = task;
  const parts = [
    late && day ? lateLabel(day) : showDay && day ? dayLabel(day) : "",
    item.time ?? "", repeatLabel(item), item.note ?? "",
  ].filter(Boolean);
  return (
    <div class={`task ${done ? "done" : ""}`}>
      <button class="check" role="checkbox" aria-checked={done} aria-label={item.title} onClick={() => apply(tick(task, app.today))}><span><Icon name="tick" size={14} width={4} /></span></button>
      <button class="main" onClick={() => openSheet(<TaskForm item={item} />)}>
        <span class="title" dir="auto">{item.title}</span>
        {parts.length > 0 && <small class={late ? "late" : ""}>{parts.map((p, i) => (i ? lowerFirst(p) : p)).join(", ")}</small>}
      </button>
      <Pill item={item} />
    </div>
  );
}
export const TaskList = ({ tasks, showDay }: { tasks: Task[]; showDay?: boolean }) => (
  <div class="card list">{tasks.map((t) => <TaskRow key={t.item.id} task={t} showDay={showDay} />)}</div>
);

export function EventCard({ item, google }: { item: Item; google?: boolean }) {
  const sub = [repeatLabel(item), item.note, remindLabel(item)].filter(Boolean).join(". ");
  return (
    <div class="card event">
      <div class="top">
        <button class="main" onClick={() => openSheet(<EventForm item={item} />)}>
          <span class={`time ${item.time ? "" : "allday"}`}>{item.time ?? "All day"}</span>
          <span class="grow"><span class="title" dir="auto">{item.title}</span>{sub && <small>{sub}</small>}</span>
        </button>
        <Pill item={item} />
      </div>
      {google && <Switch label="Show in Google Calendar" on={!!item.gcal} onChange={(v) => { set(item.id, { gcal: v || null }); if (v) void googleHint(); }} />}
    </div>
  );
}

const byTime = (a: Item, b: Item) => ((a.time ?? "") < (b.time ?? "") ? -1 : 1);
export interface Day { day: string; events: Item[]; todo: Task[]; buy: Task[] }
export function planFor(day: string): Day {
  const tasks = (kind: "todo" | "buy") => all(kind).map((i) => taskOn(i, day, app.today)).filter((t) => !!t).sort(order);
  return { day, events: all("event").filter((e) => fallsOn(e, day)).sort(byTime), todo: tasks("todo"), buy: tasks("buy") };
}
const order = (a: Task, b: Task) =>
  Number(a.done) - Number(b.done) || Number(b.late) - Number(a.late) || ((a.day ?? "9") < (b.day ?? "9") ? -1 : (a.day ?? "9") > (b.day ?? "9") ? 1 : 0)
  || ((a.item.time ?? "99") < (b.item.time ?? "99") ? -1 : (a.item.time ?? "99") > (b.item.time ?? "99") ? 1 : 0) || a.item.at - b.item.at;
const has = (p: Day) => p.events.length + p.todo.length + p.buy.length > 0;

function Plan({ plan, google }: { plan: Day; google?: boolean }) {
  return (
    <>
      {plan.events.length > 0 && <div class="events">{plan.events.map((e) => <EventCard key={e.id} item={e} google={google} />)}</div>}
      {(plan.todo.length > 0 || plan.buy.length > 0) && (
        <div class="cols">
          {plan.todo.length > 0 && <div><h3>To do</h3><TaskList tasks={plan.todo} /></div>}
          {plan.buy.length > 0 && <div><h3>To buy</h3><TaskList tasks={plan.buy} /></div>}
        </div>
      )}
    </>
  );
}

const Head = ({ title, link, href, run }: { title: string; link?: string; href?: string; run?: () => void }) => (
  <div class="head"><h2>{title}</h2>{link && (href ? <a href={href}>{link}</a> : <button onClick={run}>{link}</button>)}</div>
);
const Empty = ({ children, run }: { children: ComponentChildren; run: () => void }) => <button class="card empty" onClick={run}><span>{children}</span><Icon name="plus" size={18} /></button>;

// ---- Today

function Ahead({ title, days }: { title: string; days: Day[] }) {
  const [open, setOpen] = useState(false);
  const n = (k: "events" | "todo" | "buy") => days.reduce((s, d) => s + (k === "events" ? d.events.length : d[k].filter((t) => !t.done).length), 0);
  const events = n("events"), shown = days.filter(has);
  const summary = shown.length ? `${events} ${events === 1 ? "appointment" : "appointments"}, ${n("todo")} to do, ${n("buy")} to buy` : "Nothing planned";
  return (
    <section>
      <button class="ahead" aria-expanded={open} onClick={() => setOpen(!open)}><span><b>{title}</b><small>{summary}</small></span><Icon name="down" /></button>
      {open && (
        <div class="aheadbody">
          {!shown.length && <p class="hint">Nothing planned yet.</p>}
          {shown.map((d) => <div class="group" key={d.day}>{days.length > 1 && <h3 class="dayname">{dayLabel(d.day)}{/^\d/.test(dayLabel(d.day)) ? "" : `, ${shortDay(d.day)}`}</h3>}<Plan plan={d} /></div>)}
        </div>
      )}
    </section>
  );
}

export function Today() {
  const days = Array.from({ length: 7 }, (_, i) => planFor(addDays(app.today, i)));
  const now = days[0];
  const fresh = !["todo", "buy", "event", "log", "file"].some((k) => all(k as "todo").length);
  return (
    <main class="screen">
      <header class="titlebar"><div><p>{longDay(app.today)}</p><h1>Today</h1></div><a class="round phone" href="#settings" aria-label="Settings"><Icon name="settings" /></a></header>
      <DeviceHint />
      {fresh && app.link === "ok" && <p class="card pad">Tap + to add the first thing. If you used this app before, you can <a href="#settings">import a backup</a>.</p>}
      <section>
        <Head title="Coming up" link="Calendar" href="#calendar" />
        {now.events.length ? <div class="events">{now.events.map((e) => <EventCard key={e.id} item={e} />)}</div> : <Empty run={() => openSheet(<EventForm />)}>No appointments today</Empty>}
      </section>
      <div class="cols">
        <section>
          <Head title="To do" link="All to do" href="#lists/todo" />
          {now.todo.length ? <TaskList tasks={now.todo} /> : <Empty run={() => openSheet(<TaskForm kind="todo" />)}>Nothing to do today</Empty>}
        </section>
        <section>
          <Head title="To buy" link="All to buy" href="#lists/buy" />
          {now.buy.length ? <TaskList tasks={now.buy} /> : <Empty run={() => openSheet(<TaskForm kind="buy" />)}>Nothing to buy today</Empty>}
        </section>
      </div>
      <section>
        <Head title="Coming days" />
        <div class="aheads"><Ahead title="Tomorrow" days={[days[1]]} /><Ahead title="After tomorrow" days={[days[2]]} /><Ahead title="All week" days={days} /></div>
      </section>
    </main>
  );
}

// ---- Lists

function List({ kind }: { kind: "todo" | "buy" }) {
  const [text, setText] = useState("");
  const [when, setWhen] = useState<"today" | "tomorrow" | "any">("today");
  const [who, setWho] = useState<Who>("both");
  const input = useRef<HTMLInputElement>(null);
  const tasks = all(kind).map((i) => taskNext(i, app.today)).filter((t) => !!t).sort(order);
  const past = useMemo(() => (kind === "buy" ? [...new Set(all("buy").map((b) => b.title!))].slice(-300) : []), [kind]);
  const submit = (e: Event) => {
    e.preventDefault();
    const title = text.trim();
    if (!title) return;
    add(kind, { title, who, date: when === "any" ? null : when === "today" ? app.today : addDays(app.today, 1) });
    setText("");
    input.current?.focus(); // ready for the next one
  };
  const label = kind === "todo" ? "Add something to do" : "Add something to buy";
  return (
    <section class="liststack">
      <form class="quick" onSubmit={submit}>
        <input ref={input} class="text" dir="auto" enterkeyhint="done" aria-label={label} placeholder={label} value={text} onInput={(e) => setText(e.currentTarget.value)} maxLength={300} list={`past-${kind}`} />
        <datalist id={`past-${kind}`}>{past.map((p) => <option key={p} value={p} />)}</datalist>
        <button class="primary">Add</button>
      </form>
      <div class="chips small">
        {([["today", "Today"], ["tomorrow", "Tomorrow"], ["any", "Any day"]] as const).map(([v, t]) => <button key={v} class="chip" aria-pressed={when === v} onClick={() => setWhen(v)}>{t}</button>)}
        <button class="pillbtn end" aria-label={`For ${NAMES[who]}. Tap to change`} onClick={() => setWho(({ both: "soho", soho: "sousou", sousou: "both" } as const)[who])}><Tag who={who} /></button>
      </div>
      {tasks.length ? <TaskList tasks={tasks} showDay /> : <p class="card pad hint">{kind === "todo" ? "Nothing to do. Enjoy it." : "Nothing to buy."}</p>}
    </section>
  );
}

export function Lists({ tab }: { tab: string }) {
  const kind = tab === "buy" ? "buy" : "todo";
  return (
    <main class="screen">
      <h1>Lists</h1>
      <div class="tabs phone" role="tablist">
        <a role="tab" aria-selected={kind === "todo"} href="#lists/todo">To do</a><a role="tab" aria-selected={kind === "buy"} href="#lists/buy">To buy</a>
      </div>
      <div class="cols">
        <div class={kind === "todo" ? "" : "wide"}><h2 class="wide">To do</h2><List kind="todo" /></div>
        <div class={kind === "buy" ? "" : "wide"}><h2 class="wide">To buy</h2><List kind="buy" /></div>
      </div>
      <p class="hint">Tap a name to change who does it. Tap the text to change the rest.</p>
    </main>
  );
}

// ---- Calendar

export function Calendar({ day }: { day: string }) {
  const month = day.slice(0, 7);
  const cells = useMonth(month);
  const pick = (d: string) => {
    history.replaceState(null, "", `#calendar/${d}`); // so Back leaves the calendar, not the day
    dispatchEvent(new HashChangeEvent("hashchange"));
  };
  const jump = (n: number) => {
    const d = new Date(`${month}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    const first = d.toISOString().slice(0, 10);
    pick(first.slice(0, 7) === app.today.slice(0, 7) ? app.today : first);
  };
  const plan = planFor(day);
  return (
    <main class="screen">
      <header class="titlebar">
        <h1>{monthName(day)}{month.slice(0, 4) !== app.today.slice(0, 4) ? ` ${month.slice(0, 4)}` : ""}</h1>
        <div class="nudge">
          {day !== app.today && <button class="ghost" onClick={() => pick(app.today)}>Today</button>}
          <button class="round" aria-label="Previous month" onClick={() => jump(-1)}><Icon name="left" /></button>
          <button class="round" aria-label="Next month" onClick={() => jump(1)}><Icon name="right" /></button>
        </div>
      </header>
      <div class="calcols">
        <div class="card month">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((n) => <span class="wd" key={n}>{n}</span>)}
          {Array.from({ length: weekday(`${month}-01`) }, (_, i) => <span key={i} />)}
          {cells.map(({ d, events, tasks }) => (
            <button key={d} class={`cell ${d === app.today ? "now" : ""}`} aria-pressed={d === day} onClick={() => pick(d)}
              aria-label={`${longDay(d)}, ${events.length} ${events.length === 1 ? "appointment" : "appointments"}, ${tasks} to do or buy`}>
              <span class="n">{Number(d.slice(8))}</span>
              <span class="dots">{events.slice(0, 3).map((e) => <i key={e.id} class={e.who ?? "both"} />)}{!events.length && tasks > 0 && <i class="task" />}</span>
              <span class="names">{events.slice(0, 2).map((e) => <em key={e.id} class={e.who ?? "both"}>{e.time} {e.title}</em>)}{events.length > 2 && <em class="more">{events.length - 2} more</em>}</span>
            </button>
          ))}
        </div>
        <section class="picked">
          <Head title={longDay(day)} link="Add" run={() => openSheet(<EventForm day={day} />)} />
          {has(plan) ? <Plan plan={plan} google /> : <p class="card pad hint">Nothing planned on this day.</p>}
        </section>
      </div>
    </main>
  );
}
function useMonth(month: string) {
  const first = `${month}-01`;
  const length = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const events = all("event"), tasks = [...all("todo"), ...all("buy")];
  return useMemo(() => Array.from({ length }, (_, i) => {
    const d = addDays(first, i);
    return { d, events: events.filter((e) => fallsOn(e, d)).sort(byTime), tasks: tasks.filter((t) => { const x = taskOn(t, d, app.today); return x && !x.done; }).length };
  }), [month, all("event"), all("todo"), all("buy"), app.today]);
}

// ---- Baby

export function Baby() {
  const [day, setDay] = useState(app.today);
  const [, beat] = useState(0);
  useEffect(() => { const t = setInterval(() => beat((n) => n + 1), 30000); return () => clearInterval(t); }, []);
  const logs = all("log").sort((a, b) => b.at - a.at);
  const shown = logs.filter((l) => localDay(new Date(l.at)) === day);
  const note = all("note").sort((a, b) => b.at - a.at)[0] as Item | undefined;
  const sleeping = asleep();
  return (
    <main class="screen">
      <div><h1>Baby</h1><p class="hint under">Tap to log it. You both see it right away.</p></div>
      <div class="kinds">
        {Object.entries(LOGS).map(([type, k]) => {
          const last = logs.find((l) => l.type === type);
          const on = type === "sleep" && sleeping;
          return (
            <button key={type} class={`card kind ${on ? "on" : ""}`} onClick={() => quickLog(type)}>
              <Icon name={k.icon} />
              <span><b>{on ? "Asleep" : k.label}</b><small>{on ? `${span(Date.now() - on.at)}, tap when awake` : last ? `${localDay(new Date(last.at)) === app.today ? `${clock(last.at)}, ` : ""}${ago(last.end ?? last.at)}` : "None yet"}</small>
                {type === "medicine" && last?.note && <small dir="auto">{last.note}</small>}</span>
            </button>
          );
        })}
      </div>
      {note && (
        <button class="note" onClick={() => openSheet(<NoteForm item={note} />)}>
          <b>Note from {NAMES[note.by]}, {localDay(new Date(note.at)) === app.today ? "" : `${dayLabel(localDay(new Date(note.at))).toLowerCase()} `}{clock(note.at)}</b><span dir="auto">{note.note}</span>
        </button>
      )}
      <button class="ghost wideb" onClick={() => openSheet(<NoteForm />)}>Leave a note for {NAMES[me() === "soho" ? "sousou" : "soho"]}</button>
      <section>
        <div class="head">
          <h2>{day === app.today ? "Today so far" : dayLabel(day)}</h2>
          <div class="nudge">
            <button class="round" aria-label="Day before" onClick={() => setDay(addDays(day, -1))}><Icon name="left" /></button>
            <button class="round" aria-label="Day after" disabled={day >= app.today} onClick={() => setDay(addDays(day, 1))}><Icon name="right" /></button>
          </div>
        </div>
        {shown.length > 0 && <p class="hint sum">{summary(shown)}</p>}
        {shown.length ? (
          <div class="card list">
            {shown.map((l) => (
              <button class="log" key={l.id} onClick={() => openSheet(<LogForm item={l} />)}>
                <span class="time">{clock(l.at)}</span>
                <span class="grow"><span class="title">{LOGS[l.type ?? "feed"]?.label ?? "Log"}</span>{detail(l) && <small dir="auto">{detail(l)}</small>}</span>
                <Tag who={l.who} />
              </button>
            ))}
          </div>
        ) : <p class="card pad hint">Nothing logged on this day.</p>}
      </section>
    </main>
  );
}
const detail = (l: Item) => [l.type === "sleep" ? (l.end ? `Slept ${span(l.end - l.at)}` : "Started") : "", l.note].filter(Boolean).join(", ");
function summary(logs: Item[]): string {
  const n = (t: string) => logs.filter((l) => l.type === t).length;
  const slept = logs.reduce((s, l) => s + (l.type === "sleep" && l.end ? l.end - l.at : 0), 0);
  const many = (c: number, one: string) => (c ? `${c} ${one}${c === 1 ? "" : "s"}` : "");
  return [many(n("feed"), "feed"), many(n("diaper"), "diaper"), slept ? `${span(slept)} of sleep` : "", many(n("medicine"), "dose")].filter(Boolean).join(", ");
}

// ---- Files

export function Files() {
  const [folder, setFolder] = useState("");
  const [find, setFind] = useState("");
  const [max, setMax] = useState(60);
  const files = all("file").sort((a, b) => b.at - a.at);
  const q = find.trim().toLowerCase();
  const shown = files.filter((f) => (!folder || f.folder === folder) && (!q || `${f.title} ${f.folder}`.toLowerCase().includes(q)));
  return (
    <main class="screen">
      <div><h1>Files</h1><p class="hint under">Everything here is kept in your Koofr storage.</p></div>
      <button class="primary tall" onClick={() => pickFiles(folder || undefined)}><Icon name="upload" />Add photo or document</button>
      {uploads.length > 0 && (
        <div class="card list">
          {uploads.map((u) => (
            <div class="up" key={u.id}>
              <span class="grow"><span class="title">{u.name}</span>{u.error ? <small class="late">{u.error}</small> : <progress max={1} value={u.part} aria-label={`Uploading ${u.name}`} />}</span>
              {u.error && <><button class="ghost" onClick={() => retryUpload(u)}>Retry</button><button class="ghost" onClick={() => dropUpload(u)}>Skip</button></>}
            </div>
          ))}
        </div>
      )}
      <div class="folders">
        {["", ...folders()].map((f) => (
          <button key={f} class="card folder" aria-pressed={folder === f} onClick={() => { setFolder(f); setMax(60); }}>
            <Icon name="files" /><span><b>{f || "All"}</b><span>{f ? files.filter((x) => x.folder === f).length : files.length}</span></span>
          </button>
        ))}
      </div>
      {files.length > 8 && <input class="text" type="search" aria-label="Find a file" placeholder="Find a file" value={find} onInput={(e) => setFind(e.currentTarget.value)} />}
      <section>
        <Head title={folder || "Recently added"} />
        {shown.length ? (
          <div class="card list">{shown.slice(0, max).map((f) => <FileRow key={f.id} f={f} />)}</div>
        ) : <p class="card pad hint">{q ? "No file matches that." : "No files here yet."}</p>}
        {shown.length > max && <button class="ghost wideb" onClick={() => setMax(max + 120)}>Show more</button>}
      </section>
    </main>
  );
}
function FileRow({ f }: { f: Item }) {
  const [bad, setBad] = useState(false);
  const image = !!f.type?.startsWith("image/");
  return (
    <button class="file" onClick={() => openFile(f)}>
      <span class={`thumb ${image ? "img" : ""}`}>{image && !bad ? <img src={`/api/thumb/${f.id}`} alt="" loading="lazy" onError={() => setBad(true)} /> : <Icon name={image ? "image" : "doc"} size={20} />}</span>
      <span class="grow"><span class="title" dir="auto">{f.title}</span><small>{f.folder}, {lowerFirst(dayLabel(dayIn(f.at, Intl.DateTimeFormat().resolvedOptions().timeZone)))}</small></span>
      <Tag who={f.by} />
    </button>
  );
}
