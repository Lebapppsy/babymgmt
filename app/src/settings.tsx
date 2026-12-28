import { useEffect, useRef, useState } from "preact/hooks";
import { NAMES, type Item, type Person } from "../../shared/model";
import { api, app, me, sync } from "./store";
import { ago, closeSheet, dayLabel, Icon, openSheet, problem, SheetHead, toast } from "./ui";

interface Status { tz: string; backupAt: number; backupError: string; calendarAt: number; vapid: string; devices: string[]; calendar: string }
type Links = Record<Person, string>;

const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const installed = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

interface InstallEvent extends Event { prompt(): Promise<unknown> }
let install: InstallEvent | null = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); install = e as InstallEvent; dispatchEvent(new Event("installable")); });

// ---- Reminders on this device

const keyBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function turnOn(vapid: string) {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this app. Allow them in your device's settings, then try again.");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // One made for an earlier setup would be silently useless.
  const key = sub?.options.applicationServerKey;
  if (sub && key && btoa(String.fromCharCode(...new Uint8Array(key))) !== btoa(String.fromCharCode(...keyBytes(vapid)))) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapid) });
  const { sent } = await api<{ sent: number }>("POST", "push", sub.toJSON());
  toast(sent ? "Reminders are on. A test one is on its way." : "Saved, but the test reminder didn't go through. Try again in a minute.");
}
/** Devices sometimes get a new push address, so tell the server the current one now and then. */
export async function refreshPush() {
  if (!canPush || Notification.permission !== "granted") return;
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (!sub) return;
  const s = await api<Status>("GET", "status");
  if (!s.devices.includes(sub.endpoint)) await api("POST", "push", sub.toJSON());
}

export function DeviceHint() {
  const [, redraw] = useState(0);
  useEffect(() => { const f = () => redraw((n) => n + 1); addEventListener("installable", f); return () => removeEventListener("installable", f); }, []);
  if (app.link !== "ok" || localStorage.getItem("hint") === "no") return null;
  const hide = () => { localStorage.setItem("hint", "no"); redraw((n) => n + 1); };
  const go = (run: () => Promise<unknown>) => () => run().catch(problem).finally(() => redraw((n) => n + 1));
  let text = "", button: [string, () => void] | null = null;
  if (apple && !installed) text = "Put this on your home screen: tap the Share button, then Add to Home Screen. Reminders only work from there.";
  else if (install && !installed) { text = "Install the app on this device, so it opens in one tap."; button = ["Install", go(async () => { const i = install!; install = null; await i.prompt(); })]; }
  else if (canPush && Notification.permission === "default") { text = "Get reminders for appointments on this device."; button = ["Turn on", go(async () => turnOn((await api<Status>("GET", "status")).vapid))]; }
  else return null;
  return <div class="devicehint"><p>{text}</p><div>{button && <button class="primary" onClick={button[1]}>{button[0]}</button>}<button class="ghost" onClick={hide}>Not now</button></div></div>;
}

// ---- Settings

const share = async (url: string, name: string) => {
  try {
    if (navigator.share && /Android|iPhone|iPad/.test(navigator.userAgent)) await navigator.share({ url });
    else { await navigator.clipboard.writeText(url); toast(`${name}'s link is copied`); }
  } catch (e) { if ((e as Error).name !== "AbortError") problem("Couldn't share the link."); }
};

export function Settings() {
  const [s, setS] = useState<Status>();
  const [links, setLinks] = useState<Links>();
  const [push, setPush] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = async () => {
    try {
      const [st, l] = await Promise.all([api<Status>("GET", "status"), api<Links>("GET", "links")]);
      setS(st); setLinks(l); setError("");
      const sub = canPush ? await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null;
      setPush(!!sub && st.devices.includes(sub.endpoint));
    } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => void load(), []);
  const run = (name: string, f: () => Promise<unknown>) => async () => {
    setBusy(name);
    try { await f(); await load(); } catch (e) { problem(e); }
    setBusy("");
  };
  const url = (p: Person) => `${location.origin}/h/${links?.[p]}`;
  const feed = `${location.host}/cal/${s?.calendar}.ics`;
  const other: Person = me() === "soho" ? "sousou" : "soho";

  return (
    <main class="screen narrow">
      <h1>Settings</h1>
      {error && <p class="card pad late">{error} <button class="link" onClick={() => load()}>Try again</button></p>}

      <section class="card pad stack">
        <h2>Reminders on this device</h2>
        {push ? <><p class="hint">On. Appointments and timed to-dos will show up here.</p>
          <button class="ghost" onClick={run("push", async () => {
            const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
            if (sub) { await api("DELETE", "push", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
          })}>Turn off</button></>
          : apple && !installed ? <p class="hint">First put the app on your home screen: in Safari, tap Share, then Add to Home Screen. Open it from there and turn reminders on.</p>
          : !canPush ? <p class="hint">This browser can't show reminders. Try Chrome or Safari.</p>
          : <button class="primary" disabled={!s || busy === "push"} onClick={run("push", () => turnOn(s!.vapid))}>Turn on reminders</button>}
      </section>

      <section class="card pad stack">
        <h2>Your devices</h2>
        <p class="hint">This device is {NAMES[me()]}'s. Open a link once on each device and it stays connected. Anyone with a link can see everything, so only send them to each other.</p>
        {links && ([me(), other] as Person[]).map((p) => <button class="ghost" key={p} onClick={() => share(url(p), NAMES[p])}>{p === me() ? "Link for my other devices" : `Link for ${NAMES[p]}`}</button>)}
        <details><summary>A device was lost?</summary><div class="stack">
          <p class="hint">Make new links. Every device stops working until it opens its new one.</p>
          <button class="ghost danger" onClick={() => openSheet(<Confirm title="Make new links?" text="All other devices lose access right away. You'll need to send the new links again." label="Make new links" run={async () => {
            const l = await api<Links>("POST", "reset-links", {});
            localStorage.removeItem("linked");
            location.replace(`/h/${l[me()]}#settings`);
          }} />)}>Make new links</button>
        </div></details>
      </section>

      <section class="card pad stack">
        <h2>Google Calendar</h2>
        <p class="hint">{s?.calendarAt ? `Connected. Google last checked ${ago(s.calendarAt)}.` : "Connect it once. After that, appointments you switch on show up by themselves."} Google decides when to check, which can take up to a day.</p>
        {s && <>
          <a class="ghost" target="_blank" rel="noopener" href={`https://calendar.google.com/calendar/render?cid=${encodeURIComponent(`webcal://${feed}`)}`}>Connect Google Calendar</a>
          <a class="ghost" href={`webcal://${feed}`}>Connect Apple Calendar</a>
          <button class="ghost" onClick={async () => { try { await navigator.clipboard.writeText(`https://${feed}`); toast("Calendar address copied"); } catch { problem("Couldn't copy the address."); } }}>Copy the calendar address</button>
        </>}
      </section>

      <section class="card pad stack">
        <h2>Backups in Koofr</h2>
        {s?.backupError ? <p class="late">The last backup didn't work. {s.backupError}</p> : <p class="hint">{s?.backupAt ? `Last saved ${ago(s.backupAt)}.` : "None yet."} One file per day, in "Home and baby/Backups".</p>}
        <button class="primary" disabled={!!busy} onClick={run("backup", async () => { await api("POST", "backups", {}); toast("Backup saved to Koofr"); })}>{busy === "backup" ? "Saving..." : "Back up now"}</button>
        <button class="ghost" onClick={() => openSheet(<Backups />)}>Import a backup</button>
      </section>

      {s && <section class="card pad stack">
        <h2>Home time zone</h2>
        <p class="hint">Reminders follow the clock in {s.tz.replace(/_/g, " ")}.</p>
        {deviceTz !== s.tz && <button class="ghost" onClick={run("tz", () => api("POST", "tz", { tz: deviceTz }))}>Change to {deviceTz.replace(/_/g, " ")}</button>}
      </section>}
    </main>
  );
}

function Confirm({ title, text, label, run }: { title: string; text: string; label: string; run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div class="stack"><SheetHead title={title} /><p>{text}</p>
      <div class="actions"><button class="ghost" onClick={closeSheet}>Cancel</button>
        <button class="primary" disabled={busy} onClick={async () => { setBusy(true); try { await run(); closeSheet(); } catch (e) { closeSheet(); problem(e); } }}>{busy ? "Working..." : label}</button></div>
    </div>
  );
}

function backupName(file: string): [string, string] {
  const m = /^(\d{4}-\d\d-\d\d)(?: (\d\d)-(\d\d) (.*))?\.json$/.exec(file);
  if (!m) return [file.replace(/\.json$/, ""), ""];
  return [dayLabel(m[1]), m[2] ? `${m[2]}:${m[3]}, ${m[4]}` : "Daily backup"];
}
const KIND: [Item["kind"], string][] = [["todo", "to do"], ["buy", "to buy"], ["event", "appointments"], ["log", "baby logs"], ["file", "files"]];

function Backups() {
  const [list, setList] = useState<{ name: string }[]>();
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { api<{ name: string }[]>("GET", "backups").then(setList, (e) => setError(e.message)); }, []);
  const choose = async (label: string, get: () => Promise<string>) => {
    try {
      const text = await get();
      let items: Item[];
      try { items = JSON.parse(text).items; if (!Array.isArray(items)) throw 0; } catch { throw new Error("This file isn't a backup from this app."); }
      const counts = KIND.map(([k, t]) => [items.filter((i) => i.kind === k).length, t] as const).filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(", ");
      openSheet(<Confirm title="Import this backup?" label="Import" run={async () => { await api("POST", "restore", text); await sync(); toast("Backup imported"); }}
        text={`${label} has ${counts || "nothing in it"}. It replaces what's in the app now on all devices. What's there now is saved to Koofr first, so you can go back.`} />);
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <div class="stack">
      <SheetHead title="Import a backup" />
      {error && <p class="late">{error}</p>}
      {!list && !error && <p class="hint">Looking in Koofr...</p>}
      {list?.length === 0 && <p class="hint">No backups in Koofr yet.</p>}
      {list && list.length > 0 && <div class="menu scroll">{list.map(({ name }) => {
        const [day, sub] = backupName(name);
        return <button key={name} onClick={() => choose(day, async () => { const r = await fetch(`/api/backup?name=${encodeURIComponent(name)}`); if (!r.ok) throw new Error("Couldn't open this backup."); return r.text(); })}>
          <Icon name="doc" /><span><b>{day}</b><small>{sub}</small></span></button>;
      })}</div>}
      <button class="ghost" onClick={() => file.current?.click()}>Use a file from this device</button>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f) void choose(f.name, () => f.text()); }} />
    </div>
  );
}

// ---- First visit

export function Unlock() {
  const [ready, setReady] = useState<boolean>();
  const [password, setPassword] = useState("");
  const [links, setLinks] = useState<Links>();
  const [error, setError] = useState("");
  const check = () => api<{ ready: boolean }>("GET", "ready").then((r) => { setReady(r.ready); setError(""); }, (e) => setError(e.message));
  useEffect(() => void check(), []);
  const submit = async (e: Event) => {
    e.preventDefault();
    try { setLinks(await api<{ links: Links }>("POST", "unlock", { password, tz: deviceTz }).then((r) => r.links)); setError(""); } catch (x) { setError((x as Error).message); }
  };
  return (
    <main class="unlock">
      <img src="/icon-192.png" width="72" height="72" alt="" />
      <h1>Home and baby</h1>
      {error && <p class="late" role="alert">{error}</p>}
      {links ? <><p>Who uses this device?</p>{(["soho", "sousou"] as Person[]).map((p) => <button key={p} class={`bigpick ${p}`} onClick={() => { localStorage.removeItem("linked"); location.replace(`/h/${links[p]}`); }}>{NAMES[p]}</button>)}</>
        : ready === false ? <div class="card pad stack"><h2>One step left</h2><p>In Cloudflare, open this Worker, then Settings, then Variables and Secrets. Add these two as secrets:</p>
          <p><b>KOOFR_EMAIL</b><br />The email you use for Koofr</p><p><b>KOOFR_PASSWORD</b><br />An app password made in Koofr, not your main one</p>
          <button class="primary" onClick={check}>I've added them</button></div>
        : ready ? <form class="card pad stack" onSubmit={submit}><h2>Connect this device</h2>
          <p>Open the private link you were sent. It connects this device by itself.</p>
          <p class="hint">Setting up for the first time? Paste the Koofr app password you saved in Cloudflare. You only do this once.</p>
          <input class="text" type="password" autocomplete="off" aria-label="Koofr app password" placeholder="Koofr app password" value={password} onInput={(e) => setPassword(e.currentTarget.value)} />
          <button class="primary">Connect</button></form>
        : null}
    </main>
  );
}

