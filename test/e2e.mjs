// Runs the real server against a stand-in for Koofr, with two people on two devices.
// "npm run build && CHROMIUM=/path/to/chromium npm run e2e"
import { spawn } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { koofr } from "./koofr-stand-in.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ece = require("http_ece");

const base = "http://localhost:8799", dir = mkdtempSync(join(tmpdir(), "home-")), shots = process.env.SHOTS ?? "test-results";
mkdirSync(shots, { recursive: true });
const store = koofr(8798, "me@example.com", "abcd1234efgh5678");
const vars = join(dir, "vars");
writeFileSync(vars, "KOOFR_EMAIL=me@example.com\nKOOFR_PASSWORD=abcd1234efgh5678\nKOOFR_URL=http://127.0.0.1:8798/dav/Koofr\n");
const server = spawn("npx", ["wrangler", "dev", "--port", "8799", "--persist-to", dir, "--env-file", vars, "--show-interactive-dev-session=false"], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
server.stdout.on("data", (d) => (output += d)); server.stderr.on("data", (d) => (output += d));

const pushes = [], device = createECDH("prime256v1"), secret = randomBytes(16);
device.generateKeys();
const phonePush = createServer(async (req, res) => {
  const c = []; for await (const x of req) c.push(x);
  pushes.push({ at: Date.now(), ...JSON.parse(ece.decrypt(Buffer.concat(c), { version: "aes128gcm", privateKey: device, authSecret: secret })) });
  res.writeHead(201).end();
}).listen(8797, "127.0.0.1");

const until = async (what, f, ms = 15000) => {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(f).catch(() => false);
    if (v) return v;
    if (Date.now() > end) throw new Error(`Never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};
const ok = (s) => console.log("ok  " + s);
let browser, code = 0;
try {
  await until("server start", async () => (await fetch(base + "/api/ready")).ok, 60000);

  // ---- Strangers
  assert.equal((await fetch(base + "/api/sync", { method: "POST", headers: { Origin: base }, body: "{}" })).status, 401);
  assert.equal((await fetch(base + "/api/links")).status, 401);
  assert.equal((await fetch(base + "/api/live", { headers: { Origin: "https://evil.example" } })).status, 403);
  assert.equal((await fetch(base + "/cal/x.ics")).status, 404);
  assert.equal((await fetch(base + "/f/aaaaaaaa?until=9999999999999&key=x")).status, 403);
  assert.ok(!(await fetch(base + "/h/" + "a".repeat(32))).headers.get("set-cookie"));
  ok("someone who only has the address sees nothing");

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const errors = [];
  const quick = async (c) => { const x = await browser.newContext(c); x.setDefaultTimeout(8000); return x; };
  const watch = (p, n) => { p.on("pageerror", (e) => errors.push(`${n}: ${e.message}`)); p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|WebSocket/.test(m.text())) errors.push(`${n}: ${m.text().slice(0, 200)}`); }); return p; };
  const laptop = await quick({ viewport: { width: 1360, height: 800 }, deviceScaleFactor: 2 });
  const soho = watch(await laptop.newPage(), "soho");

  // ---- First device
  await soho.goto(base);
  await soho.getByPlaceholder("Koofr app password").fill("wrong");
  await soho.getByRole("button", { name: "Connect" }).click();
  await soho.getByText("doesn't match").waitFor();
  await soho.getByPlaceholder("Koofr app password").fill("abcd 1234 efgh 5678");
  await soho.getByRole("button", { name: "Connect" }).click();
  await soho.getByRole("button", { name: "Soho" }).click();
  await soho.getByRole("heading", { name: "Today", exact: true }).waitFor();
  ok("first device connects with the Koofr app password, once");
  const post = (page, path, body) => page.evaluate(async ([p, b]) => { const r = await fetch("/api/" + p, { method: "POST", body: JSON.stringify(b) }); return r.json(); }, [path, body]);
  const get = (page, path) => page.evaluate(async (p) => (await fetch("/api/" + p)).json(), path);
  const links = await get(soho, "links");

  // ---- Second person's phone
  const phone = await quick({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const sousou = watch(await phone.newPage(), "sousou");
  await sousou.goto(`${base}/h/${links.sousou}`);
  await sousou.getByRole("heading", { name: "Today", exact: true }).waitFor();
  const man = await sousou.evaluate(async () => (await fetch(document.querySelector("link[rel=manifest]").href)).json());
  assert.equal(man.start_url, `/h/${links.sousou}`);
  // The installed iPhone app: no shared storage at all, only the address it was installed with.
  const installed = await quick();
  const fresh = await installed.newPage();
  await fresh.goto(base + man.start_url);
  await fresh.getByRole("heading", { name: "Today", exact: true }).waitFor();
  assert.equal((await get(fresh, "status")).tz.length > 0, true);
  // And if its cookie is ever cleared, it reconnects by itself.
  await installed.clearCookies();
  await fresh.reload();
  await until("reconnect", async () => (await get(fresh, "status")).tz);
  await installed.close();
  ok("the private link works on its own in an installed app with empty storage");

  // ---- Lists, live
  await sousou.goto(`${base}/h/${links.sousou}#lists/buy`);
  await sousou.getByPlaceholder("Add something to buy").fill("Baby wipes");
  await sousou.keyboard.press("Enter");
  const t0 = Date.now();
  await soho.getByText("Baby wipes").waitFor();
  ok(`the other person sees it live (${Date.now() - t0} ms)`);
  await soho.getByRole("checkbox", { name: "Baby wipes" }).click();
  await sousou.locator(".done", { hasText: "Baby wipes" }).waitFor();

  // ---- Both offline-edit the same item
  await sousou.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready);
  await until("offline copy", () => sousou.evaluate(async () => (await (await caches.open("home-1")).keys()).some((k) => k.url.includes("/h/")) && (await (await caches.open("home-1")).keys()).some((k) => k.url.includes(".js"))));
  await phone.setOffline(true);
  await sousou.reload();
  await sousou.getByPlaceholder("Add something to buy").waitFor();
  await sousou.getByPlaceholder("Add something to buy").fill("Milk and eggs");
  await sousou.keyboard.press("Enter");
  await sousou.getByRole("button", { name: /^Baby wipes/ }).click();
  await sousou.getByLabel("Note").fill("The blue pack");
  await sousou.getByRole("button", { name: "Save" }).click();
  await soho.getByRole("main").getByRole("button", { name: /^Both\./ }).first().click(); // Soho takes it meanwhile
  await phone.setOffline(false);
  await soho.getByText("Milk and eggs").waitFor();
  await soho.getByText("The blue pack").waitFor();
  await sousou.locator(".task", { hasText: "Baby wipes" }).locator(".pill.soho").waitFor();
  ok("opens and works with no signal, then both people's changes are kept");

  // ---- A full home, for the pictures and the rest
  const day = (n) => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  let n = 0;
  const op = (kind, o) => ({ id: `sample${String(++n).padStart(3, "0")}`, set: { kind, at: Date.now() + n, ...o } });
  const task = (kind, title, d, who, o = {}) => op(kind, { title, date: d === null ? null : day(d), who, ...o });
  const now = Date.now(), H = 3600000;
  await post(soho, "sync", { since: 0, epoch: "", ops: [
    task("todo", "Sterilize the bottles", 0, "soho", { repeat: "daily", time: "20:00" }), task("todo", "Run a baby laundry load", 0, "sousou"), task("todo", "Take the bins out", 0, "soho", { repeat: "weekly", [`d:${day(0)}`]: true }),
    task("todo", "Pack the bag for the vaccine appointment", 1, "sousou"), task("todo", "Call the insurance about the hospital bill", 2, "soho"), task("todo", "Fix the bedroom blind", null, "both"), task("todo", "Send the birth papers", -2, "soho"),
    task("buy", "Diapers", 0, "soho", { repeat: "2weeks" }), task("buy", "Dishwasher tablets", 2, "both"),
    task("event", "Baby check-up", 0, "both", { time: "15:30", note: "Pediatrician", remind: 60, gcal: true }), task("event", "Grocery delivery", 0, "sousou", { time: "18:00", note: "Someone needs to be home" }),
    task("event", "Vaccine appointment", 2, "soho", { time: "09:00", note: "Bring the vaccine booklet", remind: 1440, gcal: true }), task("event", "Pharmacy pickup", 1, "sousou", { time: "11:00" }),
    op("log", { type: "feed", at: now - 0.2 * H, note: "Bottle", who: "soho" }), op("log", { type: "sleep", at: now - 1.5 * H, end: now - 0.7 * H, who: "sousou" }), op("log", { type: "medicine", at: now - 2 * H, note: "Vitamin D drops", who: "sousou" }), op("log", { type: "feed", at: now - 26 * H, note: "Bottle", who: "sousou" }),
    op("note", { by: "sousou", note: "Slept well after the bottle. Clean bottles are on the rack." }),
    { id: "bad-one-1", set: { kind: "todo", title: "x", date: "not a day", path: "/etc" } }, { id: "nope", set: { kind: "todo" } }, { id: "missing-item", set: { title: "ghost" } },
  ] });
  await soho.getByText("Send the birth papers").waitFor();
  await soho.getByText(/^From /).first().waitFor();

  // ---- Baby
  await sousou.goto(`${base}/h/${links.sousou}#baby`);
  await sousou.getByRole("button", { name: /^Diaper/ }).first().click();
  await sousou.getByRole("button", { name: "Wet" }).click();
  await soho.goto(`${base}/h/${links.soho}#baby`);
  await soho.locator(".log", { hasText: "Wet" }).waitFor();
  await sousou.getByRole("button", { name: /^Sleep/ }).first().click();
  await sousou.getByRole("button", { name: /^Asleep/ }).click();
  await sousou.getByText(/^Awake after/).waitFor();
  ok("one-tap baby log, with details after");

  // ---- Files
  const photo = await soho.screenshot({ type: "png" });
  const upload = async (page, file) => {
    await page.evaluate(() => (location.hash = "files"));
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Add photo or document" }).click();
    await (await chooser).setFiles(file);
    await page.getByRole("button", { name: /^Save to/ }).click();
  };
  await upload(sousou, { name: "First bath.png", mimeType: "image/png", buffer: photo });
  await soho.evaluate(() => (location.hash = "files"));
  await soho.getByText("First bath.png").first().waitFor();
  assert.deepEqual(store.files.get("Home and baby/Files/Photos/First bath.png"), photo);
  store.files.set("Home and baby/Files/Home/Contract #1 50%.pdf", Buffer.from("already here"));
  await upload(soho, { name: "Contract #1 50%.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 hello") });
  await until("second name", () => store.files.has("Home and baby/Files/Home/Contract #1 50% (2).pdf"));
  assert.equal(store.files.get("Home and baby/Files/Home/Contract #1 50%.pdf").toString(), "already here");
  await until("listed", async () => (await soho.locator(".file").count()) === 2);
  await until("thumb", () => soho.locator(".thumb img").evaluate((i) => i.naturalWidth === 320));
  await soho.locator(".file", { hasText: "First bath" }).click();
  await until("full photo", () => soho.locator("img.preview").evaluate((i) => i.naturalWidth === 2720));
  const href = await soho.getByRole("link", { name: "Open", exact: true }).getAttribute("href");
  const part = await fetch(base + href, { headers: { Range: "bytes=1-3" } });
  assert.equal(part.status, 206); assert.equal(Buffer.from(await part.arrayBuffer()).toString(), "PNG");
  await soho.screenshot({ path: `${shots}/laptop-file.png` });
  await soho.getByText("Rename, move or delete").click();
  await soho.getByLabel("Name").fill("Bath time.png");
  await soho.locator("dialog").getByRole("button", { name: "Medical" }).click();
  await soho.getByRole("button", { name: "Save", exact: true }).click();
  await until("moved in Koofr", () => store.files.has("Home and baby/Files/Medical/Bath time.png") && !store.files.has("Home and baby/Files/Photos/First bath.png"));
  ok("photos and documents go to Koofr, open, rename and move there, and never replace each other");

  // ---- Backups
  await soho.evaluate(() => (location.hash = "settings"));
  await soho.getByRole("button", { name: "Back up now" }).click();
  await soho.getByText("Backup saved to Koofr").waitFor();
  const saved = [...store.files.keys()].filter((f) => f.includes("/Backups/"));
  assert.match(saved[0], /Backups\/\d{4}-\d\d-\d\d \d\d-\d\d saved by hand\.json$/);
  const text = store.files.get(saved[0]).toString();
  assert.ok(!text.includes("ghost") && !text.includes(links.soho));
  // Things go wrong
  await sousou.evaluate(() => (location.hash = "files"));
  await sousou.locator(".file", { hasText: "Bath time" }).click();
  await sousou.getByText("Rename, move or delete").click();
  await sousou.getByRole("button", { name: "Delete" }).click();
  await until("kept aside", () => [...store.files.keys()].some((f) => /Deleted files\/\w+ Bath time\.png/.test(f)));
  await sousou.evaluate(() => (location.hash = "lists/buy"));
  await sousou.getByRole("button", { name: /^Milk and eggs/ }).click();
  await sousou.getByRole("button", { name: "Delete" }).click();
  await sousou.getByPlaceholder("Add something to buy").fill("Added after the backup");
  await sousou.keyboard.press("Enter");
  await soho.getByRole("button", { name: "Import a backup" }).click();
  await soho.getByRole("button", { name: /saved by hand/ }).waitFor();
  await soho.screenshot({ path: `${shots}/laptop-backups.png` });
  await soho.getByRole("button", { name: /saved by hand/ }).click();
  await soho.getByRole("button", { name: "Import", exact: true }).click();
  await soho.getByText("Backup imported").waitFor();
  await sousou.getByText("Milk and eggs").first().waitFor();
  await until("new item gone", async () => !(await sousou.getByText("Added after the backup").count()));
  await until("photo back", () => store.files.has("Home and baby/Files/Medical/Bath time.png"));
  const before = [...store.files.keys()].find((f) => f.endsWith("before import.json"));
  assert.ok(store.files.get(before).toString().includes("Added after the backup"));
  assert.ok((await post(soho, "restore", { hello: 1 })).error);
  store.down = true;
  assert.ok((await post(soho, "backups", {})).error.includes("503"));
  assert.ok((await post(soho, "restore", JSON.parse(text))).error.startsWith("Nothing was changed"));
  assert.ok((await get(soho, "status")).backupError);
  store.down = false;
  ok("backup, import on both devices, deleted photo restored, and safe when Koofr is down");

  // ---- Calendar feed
  const status = await get(soho, "status");
  const ics = await (await fetch(`${base}/cal/${status.calendar}.ics`, { headers: { "User-Agent": "Google-Calendar-Importer" } })).text();
  assert.ok(ics.includes("Baby check-up") && !ics.includes("Grocery"));
  assert.ok((await get(soho, "status")).calendarAt > 0);
  assert.equal((await fetch(base + "/api/links", { headers: { Cookie: `home=${status.calendar}` } })).status, 401);
  ok("Google feed has only the switched-on appointments and opens nothing else");

  // ---- Reminder, for real
  const sub = { endpoint: "http://127.0.0.1:8797/phone", keys: { p256dh: device.getPublicKey("base64url"), auth: secret.toString("base64url") } };
  assert.equal((await post(sousou, "push", sub)).sent, 1);
  const soon = new Date(Math.ceil((Date.now() + 3000) / 60000) * 60000), hhmm = `${String(soon.getHours()).padStart(2, "0")}:${String(soon.getMinutes()).padStart(2, "0")}`;
  const on = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, "0")}-${String(soon.getDate()).padStart(2, "0")}`;
  await post(soho, "sync", { since: 0, epoch: "", ops: [
    { id: "remind-her", set: { kind: "event", title: "Vitamin D", date: on, time: hhmm, who: "sousou", remind: 0 } },
    { id: "remind-him", set: { kind: "event", title: "Not for her", date: on, time: hhmm, who: "soho", remind: 0 } },
  ] });

  // ---- Pictures, while the clock runs
  for (const [page, name] of [[sousou, "phone"], [soho, "laptop"]]) {
    await page.reload();
    for (const s of ["today", "lists/todo", "calendar", "baby", "files", "settings"]) {
      await page.evaluate((h) => (location.hash = h), s);
      await page.waitForTimeout(350);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} ${s} is wider than the screen`);
      await page.screenshot({ path: `${shots}/${name}-${s.split("/")[0]}.png`, fullPage: name === "phone" });
    }
    await page.evaluate(() => (location.hash = "today"));
    await page.getByRole("button", { name: "Add something" }).click();
    await page.screenshot({ path: `${shots}/${name}-add.png` });
    await page.getByRole("button", { name: /^Appointment/ }).click();
    await page.screenshot({ path: `${shots}/${name}-appointment.png` });
    await page.keyboard.press("Escape");
  }
  await until("reminder", () => pushes.some((p) => p.title === "Vitamin D"), 65000);
  const late = pushes.find((p) => p.title === "Vitamin D").at - soon.getTime();
  assert.ok(late >= 0 && late < 5000, `reminder was ${late} ms off`);
  assert.equal(pushes.filter((p) => p.title === "Vitamin D").length, 1);
  assert.ok(!pushes.some((p) => p.title === "Not for her"));
  ok(`reminder reaches the right person's phone (${late} ms after the minute)`);

  // ---- Lost device
  const next = await post(soho, "reset-links", {});
  assert.notEqual(next.soho, links.soho);
  await sousou.getByText("Connect this device").waitFor({ timeout: 30000 });
  await sousou.reload();
  await sousou.getByText("Connect this device").waitFor();
  assert.equal(await sousou.evaluate(() => document.body.innerText.includes("Vitamin")), false);
  ok("new links cut off old devices");
  assert.deepEqual(errors, []);
  console.log("All good");
} catch (e) {
  code = 1;
  console.error(e);
  console.error(output.slice(-3000));
  for (const c of browser?.contexts() ?? []) for (const [i, p] of c.pages().entries()) await p.screenshot({ path: `${shots}/failed-${c.pages()[0].viewportSize()?.width}-${i}.png` }).catch(() => {});
} finally {
  await browser?.close();
  try { process.kill(-server.pid); } catch { /* already stopped */ }
  store.close(); phonePush.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(code);
}
