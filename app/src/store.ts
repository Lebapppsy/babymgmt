// Everything on screen comes from this device first. Changes show at once, are saved here,
// and go to the server as soon as there is a connection.
import { useEffect, useState } from "preact/hooks";
import { applyOp, localDay, type Item, type Kind, type Op, type Person, type Row, type SyncResult, type Value } from "../../shared/model";

export type Link = "starting" | "ok" | "offline" | "locked";

const saved = new Map<string, Row>(); // what the server has
let outbox: Op[] = []; // what it doesn't have yet
let view = new Map<string, Item>();
let meta = { rev: 0, epoch: "", person: "" as Person | "", tz: "" };
export const app = { link: "starting" as Link, loaded: false, today: localDay() };

// ---- Listeners

const listeners = new Set<() => void>();
let version = 0;
let lists = new Map<Kind, Item[]>();
function changed() {
  version++;
  lists = new Map();
  listeners.forEach((f) => f());
}
export function useStore() {
  const [, set] = useState(0);
  useEffect(() => {
    const f = () => set(version);
    listeners.add(f);
    f();
    return () => void listeners.delete(f);
  }, []);
}
export function all(kind: Kind): Item[] {
  let list = lists.get(kind);
  if (!list) {
    list = [...view.values()].filter((i) => i.kind === kind && !i.x);
    lists.set(kind, list);
  }
  return list;
}
export const byId = (id: string) => { const i = view.get(id); return i && !i.x ? i : undefined; };
export const me = (): Person => meta.person || "soho";
export const waiting = () => outbox.length;

function rebuild(ids?: Iterable<string>) {
  if (!ids) view = new Map([...saved].map(([id, r]) => [id, r.item]));
  else for (const id of ids) { const r = saved.get(id); if (r) view.set(id, r.item); else view.delete(id); }
  const only = ids && new Set(ids);
  for (const op of outbox) if (!only || only.has(op.id)) view.set(op.id, applyOp(view.get(op.id), op));
}

// ---- Saved on this device

const db = new Promise<IDBDatabase | null>((resolve) => {
  try {
    const open = indexedDB.open("home", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("rows"); open.result.createObjectStore("kv"); };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => resolve(null);
  } catch { resolve(null); }
});
async function save(rows: Row[], clear = false) {
  const d = await db;
  if (!d) return;
  const t = d.transaction(["rows", "kv"], "readwrite"), store = t.objectStore("rows");
  if (clear) store.clear();
  for (const r of rows) store.put(r, r.item.id);
  t.objectStore("kv").put(meta, "meta");
  t.objectStore("kv").put(outbox, "outbox");
}
async function load() {
  const d = await db;
  if (!d) return;
  const t = d.transaction(["rows", "kv"]);
  const get = <T,>(r: IDBRequest<T>) => new Promise<T>((ok) => { r.onsuccess = () => ok(r.result); r.onerror = () => ok(undefined as T); });
  const [rows, m, o] = await Promise.all([get(t.objectStore("rows").getAll()), get(t.objectStore("kv").get("meta")), get(t.objectStore("kv").get("outbox"))]);
  for (const r of rows ?? []) saved.set(r.item.id, r);
  if (m) meta = m;
  if (o) outbox = [...o, ...outbox];
  rebuild();
}

// ---- Changes

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join("");

export function apply(...ops: Op[]) {
  outbox.push(...ops);
  for (const op of ops) view.set(op.id, applyOp(view.get(op.id), op));
  changed();
  void save([]);
  void sync();
}
export const set = (id: string, fields: Record<string, Value>) => apply({ id, set: fields });
export function add(kind: Kind, fields: Record<string, Value>): string {
  const id = newId();
  apply({ id, set: { kind, at: Date.now(), by: me(), ...fields } });
  return id;
}

// ---- Server

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      method, body: body === undefined ? undefined : typeof body === "string" || body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch { throw new ApiError(0, "No connection. Check your internet and try again."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? "Something went wrong. Please try again.");
  return data;
}

export const linkToken = () => /^\/h\/([\w-]{32})/.exec(location.pathname)?.[1] ?? localStorage.getItem("link") ?? "";
const reconnect = async () => {
  const token = linkToken();
  if (!token) return false;
  try { await api("POST", "connect", { token }); return true; }
  catch (e) { if ((e as ApiError).status === 401) return false; throw e; }
};

function setLink(link: Link) {
  if (app.link === link) return;
  app.link = link;
  changed();
}

function receive(r: { rev: number; epoch: string; rows: Row[]; full?: boolean }) {
  if (r.full) saved.clear();
  for (const row of r.rows) if (row.rev > (saved.get(row.item.id)?.rev ?? 0)) saved.set(row.item.id, row);
  meta = { ...meta, rev: r.rev, epoch: r.epoch };
  rebuild(r.full ? undefined : r.rows.map((x) => x.item.id));
}

let busy: Promise<void> | null = null;
let again = false;
export function sync(): Promise<void> {
  if (busy) { again = true; return busy; }
  return (busy = run().finally(() => { busy = null; if (again) { again = false; void sync(); } }));
}
async function run(retried = false): Promise<void> {
  const sending = outbox.slice(0, 500);
  try {
    const r = await api<SyncResult>("POST", "sync", { since: meta.rev, epoch: meta.epoch, ops: sending });
    outbox = outbox.slice(sending.length);
    const news = r.full || r.rows.length || sending.length || r.person !== meta.person || r.tz !== meta.tz || app.link !== "ok";
    meta = { ...meta, person: r.person, tz: r.tz };
    receive(r);
    // Changes the server refused must not linger on screen.
    rebuild(sending.map((o) => o.id));
    app.link = "ok";
    if (news) { changed(); void save(r.rows, r.full); }
    listen();
    if (outbox.length) again = true;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      if (!retried && (await reconnect().catch(() => true))) return run(true);
      return lock();
    }
    setLink("offline");
    later();
  }
}

/** The links were changed, so this device may no longer keep a copy. Unsent changes stay, in case it reconnects. */
function lock() {
  saved.clear();
  meta = { rev: 0, epoch: "", person: "", tz: "" };
  rebuild();
  localStorage.removeItem("link");
  navigator.serviceWorker?.controller?.postMessage("forget");
  void save([], true);
  app.link = "locked";
  changed();
}

let retry = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
function later() {
  clearTimeout(timer);
  timer = setTimeout(() => void sync(), Math.min(60000, 2000 * 2 ** retry++));
}

let live: WebSocket | null = null;
let heard = 0;
function listen() {
  if (live || document.hidden) return;
  const ws = (live = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/live`));
  heard = Date.now();
  ws.onopen = () => { retry = 0; };
  ws.onmessage = (e) => {
    heard = Date.now();
    if (e.data === "pong") return;
    const m = JSON.parse(e.data) as { prev: number; rev: number; epoch: string; rows: Row[] };
    if (m.epoch !== meta.epoch || m.prev > meta.rev) return void sync(); // missed something
    if (m.rev <= meta.rev) return;
    receive(m);
    changed();
    void save(m.rows);
  };
  ws.onclose = () => { if (live === ws) { live = null; if (!document.hidden) later(); } };
}
setInterval(() => {
  if (document.hidden) return;
  if (localDay() !== app.today) { app.today = localDay(); changed(); }
  if (!live) return;
  if (Date.now() - heard > 70000) { const dead = live; live = null; dead.close(); void sync(); }
  else if (live.readyState === 1) live.send("ping");
}, 30000);

function wake() {
  if (document.hidden) return;
  if (localDay() !== app.today) { app.today = localDay(); changed(); }
  // Phones quietly drop connections in the background, so start a new one.
  if (live) { const old = live; live = null; old.close(); }
  retry = 0;
  if (app.link !== "locked") void sync();
}

export async function start() {
  const token = linkToken();
  if (token) localStorage.setItem("link", token);
  await load();
  app.loaded = true;
  if (saved.size) app.link = "ok";
  changed();
  document.addEventListener("visibilitychange", wake);
  addEventListener("online", wake);
  if (!token && !meta.person) return setLink("locked");
  // Opening the other person's link on this device switches it to them.
  if (token && location.pathname.startsWith("/h/") && token !== localStorage.getItem("linked")) {
    if (await reconnect().catch(() => true)) localStorage.setItem("linked", token);
  }
  await sync();
  void navigator.storage?.persist?.();
}

// ---- Files

export interface Upload { id: string; name: string; part: number; error?: string; file: File; folder: string }
export const uploads: Upload[] = [];

export function upload(files: File[], folder: string) {
  for (const file of files) {
    const up: Upload = { id: newId(), name: file.name || "Photo", part: 0, file, folder };
    uploads.push(up);
  }
  changed();
  void pump();
}
export function retryUpload(up: Upload) { up.error = undefined; up.part = 0; changed(); void pump(); }
export function dropUpload(up: Upload) { uploads.splice(uploads.indexOf(up), 1); changed(); }

let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  for (let up; (up = uploads.find((u) => !u.error)); ) {
    const u = up;
    try {
      const { file, thumb } = await prepare(u.file);
      // The preview goes first, so it is there when the file shows up on the other device.
      if (thumb) await api("PUT", `thumb/${u.id}`, thumb).catch(() => {});
      await put(u, file);
      uploads.splice(uploads.indexOf(u), 1);
      await sync();
    } catch (e) {
      u.error = e instanceof Error ? e.message : "The upload didn't finish.";
    }
    changed();
  }
  pumping = false;
}

function put(up: Upload, file: File): Promise<void> {
  return new Promise((ok, no) => {
    if (file.size > 95 * 1024 * 1024) return no(new Error("This file is over 95 MB. Add it in the Koofr app instead."));
    const x = new XMLHttpRequest();
    x.open("PUT", `/api/files?${new URLSearchParams({ id: up.id, name: file.name || "Photo.jpg", folder: up.folder })}`);
    x.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    x.upload.onprogress = (e) => { up.part = e.loaded / e.total; changed(); };
    x.onerror = () => no(new Error("The connection dropped. Try again."));
    x.onload = () => {
      if (x.status < 300) return ok();
      let error = "The upload didn't finish. Try again.";
      try { error = JSON.parse(x.responseText).error ?? error; } catch { /* not ours */ }
      no(new Error(error));
    };
    x.send(file);
  });
}

/** Makes the small preview, and turns iPhone-only HEIC photos into JPEG so every device can open them. */
async function prepare(file: File): Promise<{ file: File; thumb?: Blob }> {
  const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
  if (!heic && !/^image\/(?!svg)/.test(file.type)) return { file };
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const draw = (max: number, quality: number) => {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      return new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", quality));
    };
    const thumb = (await draw(320, 0.75)) ?? undefined;
    const full = heic ? await draw(4096, 0.92) : null;
    return { file: full ? new File([full], file.name.replace(/\.hei[cf]$/i, "") + ".jpg", { type: "image/jpeg" }) : file, thumb };
  } catch {
    return { file }; // this browser can't show it; the file itself is still fine
  } finally {
    URL.revokeObjectURL(url);
  }
}
