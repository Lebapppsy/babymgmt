import { createECDH, randomBytes, webcrypto } from "node:crypto";
import { expect, test } from "vitest";
// @ts-expect-error no types
import * as ece from "http_ece";
import { fallsOn, lastBefore, nextOn, nextReminder, taskNext, taskOn, tick, applyOp, toUtc, weekday, type Item } from "../shared/model";
import { calendar } from "../worker/ics";
import { parseList } from "../worker/koofr";
import { authorization, encrypt, newVapid } from "../worker/push";

const item = (o: Partial<Item>): Item => ({ id: "aaaaaa", kind: "todo", at: 0, by: "soho", ...o });

test("weekdays start on Monday", () => { expect(weekday("2026-12-28")).toBe(0); expect(weekday("2027-01-03")).toBe(6); });

test("repeats", () => {
  expect(nextOn(item({ date: "2026-12-28", repeat: "2weeks" }), "2026-12-29")).toBe("2027-01-11");
  const m = item({ date: "2026-10-31", repeat: "monthly" });
  expect(["2026-11-30", "2027-02-28", "2027-03-31"].every((d) => fallsOn(m, d))).toBe(true);
  expect(fallsOn(m, "2027-03-28")).toBe(false);
  expect(nextOn(item({ date: "2024-02-29", repeat: "yearly" }), "2026-01-01")).toBe("2026-02-28");
  expect(lastBefore(item({ date: "2026-12-07", repeat: "weekly" }), "2026-12-28")).toBe("2026-12-21");
  expect(lastBefore(m, "2027-03-31")).toBe("2027-02-28");
});

test("nextOn agrees with a plain day-by-day walk", () => {
  for (const repeat of ["daily", "weekly", "2weeks", "monthly", "yearly"] as const) {
    const it = item({ date: "2025-01-31", repeat });
    const hits: string[] = [];
    for (let d = Date.parse("2025-01-31"); d < Date.parse("2027-06-01"); d += 86400000) {
      const s = new Date(d).toISOString().slice(0, 10);
      if (fallsOn(it, s)) hits.push(s);
    }
    for (let i = 1; i < hits.length; i++) {
      expect(nextOn(it, new Date(Date.parse(hits[i - 1]) + 86400000).toISOString().slice(0, 10))).toBe(hits[i]);
      expect(lastBefore(it, hits[i])).toBe(hits[i - 1]);
    }
    expect(hits.length).toBe({ daily: 851, weekly: 122, "2weeks": 61, monthly: 29, yearly: 3 }[repeat]);
  }
});

test("unfinished things move to today, finished ones stay where they were finished", () => {
  const t = item({ date: "2026-12-25" });
  expect(taskOn(t, "2026-12-28", "2026-12-28")).toMatchObject({ late: true, day: "2026-12-25" });
  expect(taskOn(t, "2026-12-25", "2026-12-28")).toBeUndefined();
  const done = applyOp(t, tick(taskOn(t, "2026-12-28", "2026-12-28")!, "2026-12-28"));
  expect(taskOn(done, "2026-12-28", "2026-12-28")?.done).toBe(true);
  expect(taskNext(done, "2026-12-29")).toBeUndefined();
});

test("a missed weekly task stays until it is ticked", () => {
  const bins = item({ date: "2026-12-14", repeat: "weekly", "d:2026-12-14": true });
  const late = taskOn(bins, "2026-12-23", "2026-12-23")!;
  expect(late).toMatchObject({ late: true, day: "2026-12-21" });
  const after = applyOp(bins, tick(late, "2026-12-23"));
  expect(taskOn(after, "2026-12-23", "2026-12-23")).toBeUndefined();
  expect(taskNext(after, "2026-12-23")).toMatchObject({ day: "2026-12-28", done: false });
});

test("times follow the home clock across daylight saving", () => {
  expect(new Date(toUtc("2027-01-10", "09:00", "Europe/Paris")).toISOString()).toBe("2027-01-10T08:00:00.000Z");
  expect(new Date(toUtc("2027-07-10", "09:00", "Europe/Paris")).toISOString()).toBe("2027-07-10T07:00:00.000Z");
  expect(new Date(toUtc("2027-07-10", "00:30", "America/New_York")).toISOString()).toBe("2027-07-10T04:30:00.000Z");
});

test("reminders", () => {
  const at = (s: string) => Date.parse(s);
  const e = item({ kind: "event", date: "2027-01-10", time: "15:30", remind: 60 });
  expect(nextReminder(e, at("2027-01-01T00:00Z"), "UTC")!.at).toBe(at("2027-01-10T14:30Z"));
  expect(nextReminder(e, at("2027-01-10T14:30Z"), "UTC")).toBeUndefined();
  expect(nextReminder({ ...e, time: undefined, remind: 1440 }, at("2027-01-01T00:00Z"), "UTC")!.at).toBe(at("2027-01-09T09:00Z"));
  const daily = item({ date: "2027-01-01", time: "20:00", repeat: "daily", "d:2027-01-05": true });
  expect(nextReminder(daily, at("2027-01-05T10:00Z"), "UTC")!.day).toBe("2027-01-06");
  expect(nextReminder(item({ date: "2027-01-01" }), 0, "UTC")).toBeUndefined();
});

test("calendar feed holds only chosen appointments", () => {
  const ics = calendar([
    item({ id: "event1", kind: "event", title: "Check-up; room 2, floor 1", note: "é".repeat(80), date: "2027-01-10", time: "15:30", gcal: true }),
    item({ id: "event2", kind: "event", title: "Private", date: "2027-01-10" }),
    item({ id: "event3", kind: "event", title: "Class", date: "2027-01-31", time: "10:00", repeat: "monthly", gcal: true }),
  ], "Europe/Paris");
  expect(ics).toContain("SUMMARY:Check-up\\; room 2\\, floor 1");
  expect(ics).toContain("DTSTART:20270110T143000Z");
  expect(ics).toContain("DTSTART;TZID=Europe/Paris:20270131T100000");
  expect(ics).not.toContain("Private");
  expect(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
});

test("Koofr listing", () => {
  const xml = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/Koofr/Backups/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
<D:response><D:href>/dav/Koofr/Backups/2026-12-28%20a&amp;b.json</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>12</D:getcontentlength></D:prop></D:propstat></D:response></D:multistatus>`;
  expect(parseList(xml)).toEqual([{ name: "2026-12-28 a&b.json", size: 12, dir: false }]);
});

test("notifications can be read by the device and prove who sent them", async () => {
  const device = createECDH("prime256v1");
  device.generateKeys();
  const auth = randomBytes(16);
  const sub = { endpoint: "https://push.example/x", keys: { p256dh: device.getPublicKey("base64url"), auth: auth.toString("base64url") } };
  const body = await encrypt(sub, '{"title":"Bébé"}');
  expect(ece.decrypt(Buffer.from(body), { version: "aes128gcm", privateKey: device, authSecret: auth }).toString()).toBe('{"title":"Bébé"}');

  const vapid = await newVapid();
  const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec(await authorization(sub.endpoint, vapid, "https://home.example"))!;
  const [h, p, s] = jwt.split(".");
  const key = await webcrypto.subtle.importKey("raw", Buffer.from(k, "base64url"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  expect(await webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(s, "base64url"), Buffer.from(`${h}.${p}`))).toBe(true);
  expect(JSON.parse(Buffer.from(p, "base64url").toString()).aud).toBe("https://push.example");
});
