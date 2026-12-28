import { DurableObject } from "cloudflare:workers";
import {
  addDays, applyOp, dayIn, FOLDERS, isDay, KINDS, NAMES, nextReminder, safeName, timeIn,
  type Item, type Kind, type Op, type Person, type Reminder, type Row, type SyncResult, type Value,
} from "../shared/model";
import { hmac, random, same } from "./crypto";
import { calendar } from "./ics";
import { cleanPassword, Koofr, type KoofrEnv } from "./koofr";
import { newVapid, send, type Subscription, type Vapid } from "./push";

export interface Env extends KoofrEnv { HOME: DurableObjectNamespace<Home>; ASSETS: Fetcher }
export type Role = Person | "calendar";
export interface Status {
  tz: string; backupAt: number; backupError: string; calendarAt: number; vapid: string; devices: string[]; calendar: string;
}
interface Backup { app: "home-and-baby"; version: 1; savedAt: string; tz: string; items: Item[] }

const PEOPLE: Person[] = ["soho", "sousou"];
const MINUTE = 60000;
const BACKUP_WAIT = 30 * MINUTE;
const SERVER_FIELDS = new Set(["id", "path", "size", "__proto__", "constructor", "prototype"]);
const TEXT_FIELDS = new Set(["kind", "title", "note", "who", "date", "time", "repeat", "done", "type", "folder", "by"]);

/**
 * The one shared home. All changes pass through here one at a time, so both people always
 * end up with the same data. It also wakes itself for reminders and backups.
 */
export class Home extends DurableObject<Env> {
  private sql = this.ctx.storage.sql;
  private rows = new Map<string, Row>();
  private rev = 0;
  private koofr = new Koofr(this.env);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS thumbs (id TEXT PRIMARY KEY, data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, person TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS moves (id TEXT PRIMARY KEY, tries INTEGER NOT NULL, due INTEGER NOT NULL);
    `);
    for (const r of this.sql.exec<{ id: string; rev: number; data: string }>("SELECT * FROM items")) {
      this.rows.set(r.id, { rev: r.rev, item: JSON.parse(r.data) });
      this.rev = Math.max(this.rev, r.rev);
    }
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private get(k: string): string { return this.sql.exec<{ v: string }>("SELECT v FROM kv WHERE k = ?", k).toArray()[0]?.v ?? ""; }
  private set(k: string, v: string | number) { this.sql.exec("INSERT OR REPLACE INTO kv VALUES (?, ?)", k, String(v)); }
  private once(k: string, make: () => string): string {
    let v = this.get(k);
    if (!v) this.set(k, (v = make()));
    return v;
  }
  private get tz() { return this.get("tz") || "UTC"; }
  private get epoch() { return this.once("epoch", () => random(9)); }

  // ---- Private links. No accounts: each link is a long secret that says whose it is.

  private async token(role: Role) { return (await hmac(this.once("secret", () => random(32)), role)).slice(0, 32); }

  async who(token: string): Promise<Role | null> {
    for (const role of [...PEOPLE, "calendar"] as Role[]) if (await same(token, await this.token(role))) return role;
    return null;
  }
  async links(): Promise<Record<Person, string>> { return { soho: await this.token("soho"), sousou: await this.token("sousou") }; }

  /** The first device proves it belongs to the owner with the Koofr app password set in the hosting settings. */
  async unlock(password: string, tz: string): Promise<{ links?: Record<Person, string>; error?: string }> {
    const hour = Math.floor(Date.now() / (60 * MINUTE));
    const [h, n] = this.get("tries").split(":").map(Number);
    const tries = h === hour ? n : 0;
    if (tries >= 20) return { error: "Too many tries. Wait an hour, then try again." };
    if (!(await same(cleanPassword(password), cleanPassword(this.env.KOOFR_PASSWORD)))) {
      this.set("tries", `${hour}:${tries + 1}`);
      return { error: "That doesn't match the Koofr app password saved in Cloudflare." };
    }
    if (!this.get("tz")) this.setTz(tz);
    return { links: await this.links() };
  }

  async resetLinks(): Promise<Record<Person, string>> {
    this.set("secret", random(32));
    this.sql.exec("DELETE FROM subs");
    for (const ws of this.ctx.getWebSockets()) ws.close(4001, "links changed");
    return this.links();
  }

  setTz(tz: string) {
    try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { return; }
    this.set("tz", tz);
    this.schedule();
  }

  // ---- Sync

  sync(person: Person, req: { since: number; epoch: string; ops: Op[] }): SyncResult {
    const ops = (Array.isArray(req.ops) ? req.ops : []).slice(0, 500).map(clean).filter((o) => o !== null);
    if (ops.length) {
      // Anything already due goes out first, so an edit can't swallow a reminder.
      this.ctx.waitUntil(this.remind());
      this.change(ops.flatMap((op) => {
        const old = this.rows.get(op.id)?.item;
        if (!old && (!op.set.kind || op.set.kind === "file")) return [];
        if (old) { delete op.set.kind; delete op.set.by; }
        else { op.set.by ??= person; op.set.at ??= Date.now(); }
        return [applyOp(old, op)];
      }));
    }
    const full = req.epoch !== this.epoch || !(req.since <= this.rev);
    const rows = [...this.rows.values()].filter((r) => (full ? !r.item.x : r.rev > req.since));
    return { rev: this.rev, epoch: this.epoch, full, rows, tz: this.tz, person };
  }

  private change(items: Item[]) {
    if (!items.length) return;
    const prev = this.rev, rows: Row[] = [];
    this.ctx.storage.transactionSync(() => {
      for (const item of items) {
        for (const k of Object.keys(item)) if (k.startsWith("d:") && k.slice(2) < addDays(dayIn(Date.now(), this.tz), -120)) delete item[k as "d:"];
        const row = { rev: ++this.rev, item };
        this.rows.set(item.id, row);
        rows.push(row);
        this.sql.exec("INSERT OR REPLACE INTO items VALUES (?, ?, ?)", item.id, row.rev, JSON.stringify(item));
        if (item.kind === "file") this.sql.exec("INSERT OR REPLACE INTO moves VALUES (?, 0, 0)", item.id);
      }
    });
    if (!Number(this.get("backupDue"))) this.set("backupDue", Date.now() + BACKUP_WAIT);
    this.tell({ prev, rev: this.rev, epoch: this.epoch, rows });
    this.schedule();
  }

  private tell(msg: object) {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(text); } catch { /* closing */ } }
  }

  async fetch(): Promise<Response> {
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  webSocketMessage() {}
  webSocketClose(ws: WebSocket) { try { ws.close(); } catch { /* already closed */ } }

  // ---- Files. The bytes are in Koofr; this keeps the list and small previews.

  file(id: string): { path: string; name: string; type: string } | null {
    const f = this.rows.get(id)?.item;
    return f?.kind === "file" && f.path ? { path: f.path, name: f.title ?? "file", type: f.type ?? "" } : null;
  }
  addFile(person: Person, f: { id: string; title: string; folder: string; type: string; size: number; path: string }) {
    this.change([{ ...f, kind: "file", at: Date.now(), by: person, who: person }]);
  }
  thumb(id: string): ArrayBuffer | null {
    return this.sql.exec<{ data: ArrayBuffer }>("SELECT data FROM thumbs WHERE id = ?", id).toArray()[0]?.data ?? null;
  }
  setThumb(id: string, data: ArrayBuffer) { this.sql.exec("INSERT OR REPLACE INTO thumbs VALUES (?, ?)", id, data); }
  async fileKey(id: string, until: number) { return (await hmac(this.once("secret", () => random(32)), `file:${id}:${until}`)).slice(0, 32); }

  /** Makes Koofr match the app: renamed, moved, deleted and restored files. Deleted files are kept in their own folder. */
  private async moveFiles() {
    const jobs = this.sql.exec<{ id: string; tries: number }>("SELECT id, tries FROM moves WHERE due <= ? LIMIT 8", Date.now()).toArray();
    for (const { id, tries } of jobs) {
      const f = this.rows.get(id)?.item;
      const want = f && filePath(f);
      if (f?.path && want && !samePlace(f.path, want)) {
        try {
          const to = await this.koofr.free(want);
          await this.koofr.move(f.path, to);
          const now = this.rows.get(id)!.item;
          this.change([{ ...now, path: to }]);
          continue; // that queued one more look, in case it changed again meanwhile
        } catch (e) {
          console.warn("file move failed", String(e));
          if (tries < 8) {
            this.sql.exec("UPDATE moves SET tries = ?, due = ? WHERE id = ?", tries + 1, Date.now() + MINUTE * 2 ** tries, id);
            continue;
          }
        }
      }
      this.sql.exec("DELETE FROM moves WHERE id = ?", id);
    }
  }

  // ---- Backups: one dated file per day in Koofr, kept up to date during the day.

  private snapshot(): Backup {
    const items = [...this.rows.values()].map((r) => r.item).filter((i) => !i.x);
    return { app: "home-and-baby", version: 1, savedAt: new Date().toISOString(), tz: this.tz, items };
  }

  async backup(label = ""): Promise<{ name?: string; error?: string }> {
    const data = this.snapshot();
    this.set("backupDue", 0);
    // An empty app must never replace a good backup.
    if (!data.items.length) return { error: "There is nothing to back up yet." };
    const now = Date.now();
    const name = dayIn(now, this.tz) + (label && ` ${timeIn(now, this.tz).replace(":", "-")} ${label}`) + ".json";
    try {
      await this.koofr.put(`Backups/${name}`, JSON.stringify(data, null, 1), "application/json");
      this.set("backupAt", now);
      this.set("backupError", "");
      return { name };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.set("backupError", error);
      this.set("backupDue", now + 60 * MINUTE);
      return { error };
    } finally {
      this.schedule();
    }
  }

  async backups(): Promise<{ name: string; size: number }[]> {
    const all = await this.koofr.list("Backups");
    return all.filter((f) => !f.dir && f.name.endsWith(".json")).map(({ name, size }) => ({ name, size }))
      .sort((a, b) => (a.name < b.name ? 1 : -1));
  }
  async readBackup(name: string): Promise<string> { return (await this.koofr.get(`Backups/${safeName(name)}`)).text(); }

  /** Replaces everything with the backup. What was there is saved to Koofr first, so this can be undone. */
  async restore(text: string): Promise<{ count?: number; error?: string }> {
    let data: Backup;
    try { data = JSON.parse(text); } catch { return { error: "This file isn't a backup from this app." }; }
    if (data?.app !== "home-and-baby" || !Array.isArray(data.items)) return { error: "This file isn't a backup from this app." };
    const items = data.items.filter((i) => i && typeof i.id === "string" && ID.test(i.id) && KINDS.includes(i.kind));
    if (!items.length) return { error: "This backup is empty." };
    if ([...this.rows.values()].some((r) => !r.item.x)) {
      const saved = await this.backup("before import");
      if (saved.error) return { error: `Nothing was changed, because the current data couldn't be saved first. ${saved.error}` };
    }
    const keep = new Set(items.map((i) => i.id));
    const next = items.map((i) => {
      const path = this.rows.get(i.id)?.item.path; // where the file is now, even if it was deleted since
      return path ? { ...i, path } : i;
    });
    for (const { item } of this.rows.values()) if (!keep.has(item.id) && !item.x) next.push({ ...item, x: true });
    this.set("epoch", random(9));
    this.set("lastCheck", Date.now());
    if (!this.get("tz") && data.tz) this.setTz(data.tz);
    this.change(next);
    return { count: items.length };
  }

  // ---- Reminders

  async subscribe(person: Person, sub: Subscription, origin: string) {
    this.set("origin", origin);
    this.sql.exec("INSERT OR REPLACE INTO subs VALUES (?, ?, ?)", sub.endpoint, person, JSON.stringify(sub));
  }
  unsubscribe(endpoint: string) { this.sql.exec("DELETE FROM subs WHERE endpoint = ?", endpoint); }

  private async vapid(): Promise<Vapid> {
    const saved = this.get("vapid");
    if (saved) return JSON.parse(saved);
    const made = await newVapid();
    return JSON.parse(this.once("vapid", () => JSON.stringify(made)));
  }

  async notify(to: { person?: Person; endpoint?: string }, message: object): Promise<number> {
    const subs = this.sql.exec<{ endpoint: string; person: string; data: string }>("SELECT * FROM subs").toArray()
      .filter((s) => (to.endpoint ? s.endpoint === to.endpoint : !to.person || s.person === to.person));
    const vapid = await this.vapid();
    const results = await Promise.all(subs.map(async (s) => {
      const r = await send(JSON.parse(s.data), vapid, this.get("origin"), message);
      if (r === "gone") this.unsubscribe(s.endpoint);
      return r;
    }));
    return results.filter((r) => r === "ok").length;
  }

  private async remind() {
    const now = Date.now();
    // After a long outage, old reminders are noise.
    const from = Math.max(Number(this.get("lastCheck")) || now, now - 3 * 60 * MINUTE);
    this.set("lastCheck", now);
    const due: Reminder[] = [];
    for (const { item } of this.rows.values()) {
      const r = nextReminder(item, from, this.tz);
      if (r && r.at <= now) due.push(r);
    }
    const today = dayIn(now, this.tz);
    await Promise.all(due.map(({ item, day }) => {
      const when = day === today ? "Today" : day === addDays(today, 1) ? "Tomorrow" : day;
      const lead = item.kind === "buy" ? "To buy" : item.kind === "todo" ? "To do" : when + (item.time ? ` at ${item.time}` : "");
      return this.notify({ person: item.who && item.who !== "both" ? item.who : undefined }, {
        title: item.title ?? NAMES.both, body: [lead, item.note].filter(Boolean).join(". "), tag: `${item.id}:${day}`,
        go: item.kind === "event" ? `calendar/${day}` : "today",
      });
    }));
  }

  // ---- Waking up

  private schedule() {
    const now = Date.now();
    let at = Number(this.get("backupDue")) || Infinity;
    const from = Number(this.get("lastCheck")) || now;
    if (!this.get("lastCheck")) this.set("lastCheck", now);
    for (const { item } of this.rows.values()) at = Math.min(at, nextReminder(item, from, this.tz)?.at ?? Infinity);
    const move = this.sql.exec<{ due: number | null }>("SELECT MIN(due) AS due FROM moves").one().due;
    if (move !== null) at = Math.min(at, move);
    if (at < Infinity) this.ctx.storage.setAlarm(Math.max(at, now + 50));
    else this.ctx.storage.deleteAlarm();
  }

  async alarm() {
    try {
      await this.remind();
      await this.moveFiles();
      const due = Number(this.get("backupDue"));
      if (due && due <= Date.now()) await this.backup();
    } finally {
      this.schedule();
    }
  }

  // ---- Everything else

  async calendar(google: boolean): Promise<string> {
    if (google) this.set("calendarAt", Date.now());
    return calendar([...this.rows.values()].map((r) => r.item), this.tz);
  }

  async status(person: Person): Promise<Status> {
    return {
      tz: this.tz, backupAt: Number(this.get("backupAt")), backupError: this.get("backupError"),
      calendarAt: Number(this.get("calendarAt")), vapid: (await this.vapid()).pub, calendar: await this.token("calendar"),
      devices: this.sql.exec<{ endpoint: string }>("SELECT endpoint FROM subs WHERE person = ?", person).toArray().map((s) => s.endpoint),
    };
  }
}

const ID = /^[\w-]{6,40}$/;

/** Keeps only well-formed changes; a bad one is dropped rather than stored. */
function clean(op: Op): Op | null {
  if (!op || typeof op.id !== "string" || !ID.test(op.id) || !op.set || typeof op.set !== "object") return null;
  const set: Record<string, Value> = {};
  for (const [k, v] of Object.entries(op.set).slice(0, 40)) {
    if (SERVER_FIELDS.has(k) || k.length > 20) continue;
    if (v !== null && !["string", "number", "boolean"].includes(typeof v)) continue;
    if (typeof v === "string" && v.length > 5000) continue;
    if (v !== null && TEXT_FIELDS.has(k) !== (typeof v === "string")) continue;
    if (v && (k === "date" || k === "done") && !isDay(v)) continue;
    if (v && k === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v as string)) continue;
    if (v && k === "repeat" && !["daily", "weekly", "2weeks", "monthly", "yearly"].includes(v as string)) continue;
    if (k === "kind" && v && !KINDS.includes(v as unknown as Kind)) continue;
    set[k] = v;
  }
  return Object.keys(set).length ? { id: op.id, set } : null;
}

export function filePath(f: Item): string {
  const name = safeName(f.title ?? "") || "file";
  return f.x ? `Deleted files/${f.id} ${name}` : `Files/${safeName(f.folder ?? "") || FOLDERS[4]}/${name}`;
}
/** True when the only difference is a "(2)" added because the name was taken. */
function samePlace(have: string, want: string): boolean {
  return have === want || have.replace(/ \(\d+\)(\.[^./]+)?$/, "$1") === want;
}
