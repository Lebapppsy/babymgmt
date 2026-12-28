import { safeName, type Person } from "../shared/model";
import { Home, type Env, type Role } from "./home";
import { Koofr, KoofrError } from "./koofr";
import type { Subscription } from "./push";

export { Home };

const TOKEN = /^[\w-]{32}$/;
const YEAR = 400 * 86400;
const MAX_UPLOAD = 95 * 1024 * 1024;

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
const fail = (status: number, error: string) => json({ error }, status);
const cookie = (token: string) => `home=${token}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`;
const readCookie = (req: Request) => /(?:^|; )home=([\w-]{32})(?:;|$)/.exec(req.headers.get("Cookie") ?? "")?.[1];

// Remembered briefly so previews and files don't each need a round trip.
const known = new Map<string, { role: Role; until: number }>();
async function who(env: Env, token: string | undefined): Promise<Role | null> {
  if (!token || !TOKEN.test(token)) return null;
  const hit = known.get(token);
  if (hit && hit.until > Date.now()) return hit.role;
  const role = await home(env).who(token);
  if (role) known.set(token, { role, until: Date.now() + 20000 });
  else known.delete(token);
  return role;
}
const home = (env: Env) => env.HOME.get(env.HOME.idFromName("home"));

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      const [, area, a, b] = url.pathname.split("/");
      if (area === "api") return await api(req, env, url);
      if (area === "f") return await openFile(req, env, url, a);
      if (area === "cal") return await feed(req, env, a);
      if (area === "h" && b === "app.webmanifest") return manifest(a);
      return await page(req, env, area === "h" ? a : "");
    } catch (e) {
      if (e instanceof KoofrError) return fail(502, e.message);
      console.error(e instanceof Error ? e.stack : e);
      return fail(500, "Something went wrong. Please try again.");
    }
  },
} satisfies ExportedHandler<Env>;

/**
 * The private link is part of the address on purpose. An iPhone keeps a home-screen app's storage
 * apart from Safari's, so the installed app has to carry its own link to stay connected.
 */
async function page(req: Request, env: Env, given: string): Promise<Response> {
  const token = TOKEN.test(given ?? "") ? given : "";
  if (!token) {
    const saved = readCookie(req);
    const role = await who(env, saved);
    if (role && role !== "calendar") return new Response(null, { status: 302, headers: { Location: `/h/${saved}`, "Cache-Control": "no-store" } });
  }
  const shell = await env.ASSETS.fetch(new URL("/index.html", req.url).toString());
  const html = (await shell.text()).replace('<link rel="manifest" href="/app.webmanifest"', `<link rel="manifest" href="${token ? `/h/${token}` : ""}/app.webmanifest"`);
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex",
    "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' wss://HOST; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'".replace("HOST", new URL(req.url).host),
  });
  const role = await who(env, token);
  if (role && role !== "calendar") headers.set("Set-Cookie", cookie(token));
  return new Response(html, { headers });
}

function manifest(token: string): Response {
  if (!TOKEN.test(token)) return fail(404, "Not found");
  const icon = (src: string, sizes: string, purpose: string) => ({ src, sizes, type: "image/png", purpose });
  return json({
    id: "/", name: "Home and baby", short_name: "Home", start_url: `/h/${token}`, scope: "/", display: "standalone",
    background_color: "#EDF1F4", theme_color: "#EDF1F4",
    icons: [icon("/icon-192.png", "192x192", "any"), icon("/icon-512.png", "512x512", "any"), icon("/icon-mask.png", "512x512", "maskable")],
  }, 200, { "Content-Type": "application/manifest+json" });
}

async function feed(req: Request, env: Env, name = ""): Promise<Response> {
  if ((await who(env, name.replace(/\.ics$/, ""))) !== "calendar") return fail(404, "Not found");
  const google = /google/i.test(req.headers.get("User-Agent") ?? "");
  return new Response(await home(env).calendar(google), {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-cache" },
  });
}

const SHOWN = /^(image\/(jpeg|png|gif|webp|avif|heic|heif|bmp)|video\/|audio\/|application\/pdf$|text\/plain$)/;

/** Opens a file through a link that works for an hour, because an iPhone opens documents outside the app. */
async function openFile(req: Request, env: Env, url: URL, id = ""): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Not allowed");
  const until = Number(url.searchParams.get("until"));
  const key = url.searchParams.get("key");
  if (!(until > Date.now()) || !key || key !== (await home(env).fileKey(id, until))) return fail(403, "This link has expired. Open the file from the app again.");
  const file = await home(env).file(id);
  if (!file) return fail(404, "This file isn't in the app any more.");
  const from = await new Koofr(env).get(file.path, req.headers.get("Range"));
  const inline = SHOWN.test(file.type) && !url.searchParams.has("save");
  const headers = new Headers({
    "Content-Type": inline ? file.type : "application/octet-stream",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16))}`,
    "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Accept-Ranges": "bytes",
  });
  // Browsers' own PDF viewers don't run inside a sandbox.
  if (file.type !== "application/pdf") headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; sandbox");
  for (const h of ["Content-Length", "Content-Range"]) if (from.headers.has(h)) headers.set(h, from.headers.get(h)!);
  return new Response(from.body, { status: from.status, headers });
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.slice(5);
  const is = (method: string, p: string) => req.method === method && path === p;
  const ready = !!(env.KOOFR_EMAIL && env.KOOFR_PASSWORD);

  // Other websites can't make changes, even in a browser that is connected.
  const origin = req.headers.get("Origin");
  if ((req.method !== "GET" || path === "live") && origin !== url.origin) return fail(403, "Not allowed");

  if (is("GET", "ready")) return json({ ready });
  if (is("POST", "unlock")) {
    if (!ready) return fail(409, "The Koofr email and app password aren't saved in Cloudflare yet.");
    const { password, tz } = await req.json<{ password: string; tz: string }>();
    const result = await home(env).unlock(String(password), String(tz));
    return json(result, result.error ? 403 : 200);
  }
  if (is("POST", "connect")) {
    const { token } = await req.json<{ token: string }>();
    const role = await who(env, token);
    if (!role || role === "calendar") return fail(401, "This link no longer works.");
    return json({ person: role }, 200, { "Set-Cookie": cookie(token) });
  }

  const role = await who(env, readCookie(req));
  if (!role || role === "calendar") return fail(401, "Not connected");
  const person: Person = role;
  const it = home(env);

  if (is("POST", "sync")) return json(await it.sync(person, await req.json()));
  if (is("GET", "live")) return it.fetch(req);
  if (is("GET", "links")) return json(await it.links());
  if (is("GET", "status")) return json(await it.status(person));
  if (is("POST", "tz")) { await it.setTz((await req.json<{ tz: string }>()).tz); return json({}); }
  if (is("POST", "reset-links")) { known.clear(); return json(await it.resetLinks()); }

  if (is("POST", "push")) {
    const sub = await req.json<Subscription>();
    const secure = env.KOOFR_URL ? /^https?:\/\// : /^https:\/\//; // tests run against local stand-ins
    if (!secure.test(sub?.endpoint) || !sub.keys?.p256dh || !sub.keys.auth) return fail(400, "Bad subscription");
    await it.subscribe(person, sub, url.origin);
    const sent = await it.notify({ endpoint: sub.endpoint }, { title: "Reminders are on", body: "This device will get reminders for the home and the baby.", tag: "hello", go: "today" });
    return json({ sent });
  }
  if (is("DELETE", "push")) { await it.unsubscribe((await req.json<{ endpoint: string }>()).endpoint); return json({}); }

  if (is("GET", "backups")) return json(await it.backups());
  if (is("POST", "backups")) { const r = await it.backup("saved by hand"); return json(r, r.error ? 502 : 200); }
  if (is("GET", "backup")) {
    return new Response(await it.readBackup(url.searchParams.get("name") ?? ""), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }
  if (is("POST", "restore")) { const r = await it.restore(await req.text()); return json(r, r.error ? 400 : 200); }

  if (is("PUT", "files")) return upload(req, env, url, person);
  const [area, id] = path.split("/");
  if (!/^[\w-]{6,40}$/.test(id ?? "")) return fail(404, "Not found");
  if (area === "file" && req.method === "GET") {
    const until = Date.now() + 3600000;
    return json({ url: `/f/${id}?until=${until}&key=${await it.fileKey(id, until)}` });
  }
  if (area === "thumb" && req.method === "GET") {
    const data = await it.thumb(id);
    return data ? new Response(data, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable" } }) : fail(404, "No preview");
  }
  if (area === "thumb" && req.method === "PUT") {
    const data = await req.arrayBuffer();
    const jpeg = new Uint8Array(data.slice(0, 2));
    if (data.byteLength > 200000 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return fail(400, "Bad preview");
    await it.setThumb(id, data);
    return json({});
  }
  return fail(404, "Not found");
}

async function upload(req: Request, env: Env, url: URL, person: Person): Promise<Response> {
  const q = (k: string) => url.searchParams.get(k) ?? "";
  const id = q("id"), title = safeName(q("name")) || "file", folder = safeName(q("folder")) || "Home";
  const size = Number(req.headers.get("Content-Length"));
  if (!/^[\w-]{6,40}$/.test(id)) return fail(400, "Bad file");
  if (!(size > 0) || !req.body) return fail(400, "This file is empty.");
  if (size > MAX_UPLOAD) return fail(413, "This file is over 95 MB. Add it in the Koofr app instead.");
  if (await home(env).file(id)) return json({}); // a retry of an upload that did arrive
  const type = (req.headers.get("Content-Type") ?? "").split(";")[0].slice(0, 100) || "application/octet-stream";
  const koofr = new Koofr(env);
  const dir = `Files/${folder}`;
  await koofr.folder(dir);
  const path = await koofr.free(`${dir}/${title}`);
  const sized = new FixedLengthStream(size);
  await Promise.all([req.body.pipeTo(sized.writable), koofr.put(path, sized.readable, type, size)]);
  await home(env).addFile(person, { id, title, folder, type, size, path });
  return json({});
}
