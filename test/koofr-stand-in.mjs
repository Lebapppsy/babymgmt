// A small WebDAV server that behaves like Koofr, so tests never touch a real account.
import { createServer } from "node:http";

export function koofr(port, user, password) {
  const files = new Map(), folders = new Set([""]), log = [];
  const auth = "Basic " + Buffer.from(`${user}:${password}`).toString("base64");
  const clean = (u) => decodeURIComponent(new URL(u, "http://x").pathname).replace(/^\/dav\/Koofr\/?/, "").replace(/\/$/, "");
  const parent = (p) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
  const esc = (s) => s.split("/").map(encodeURIComponent).join("/");
  const state = { files, folders, log, down: false, close: () => server.close() };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const p = clean(req.url), end = (s, h = {}, b) => { log.push(`${req.method} ${p} ${s}`); res.writeHead(s, h).end(b); };
    if (state.down) return end(503);
    if (req.headers.authorization !== auth) return end(401);
    if (req.method === "MKCOL") {
      if (folders.has(p) || files.has(p)) return end(405);
      if (!folders.has(parent(p))) return end(409);
      folders.add(p); return end(201);
    }
    if (req.method === "PUT") {
      if (!req.headers["content-length"]) return end(411);
      if (!folders.has(parent(p))) return end(409);
      files.set(p, Buffer.concat(chunks)); return end(201);
    }
    if (req.method === "GET") {
      const f = files.get(p);
      if (!f) return end(404);
      const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
      if (!r) return end(200, { "Content-Length": f.length }, f);
      const to = r[2] ? Number(r[2]) : f.length - 1, part = f.subarray(Number(r[1]), to + 1);
      return end(206, { "Content-Length": part.length, "Content-Range": `bytes ${r[1]}-${to}/${f.length}` }, part);
    }
    if (req.method === "MOVE") {
      const to = clean(req.headers.destination);
      if (!files.has(p)) return end(404);
      if (!folders.has(parent(to))) return end(409);
      if (files.has(to) && req.headers.overwrite === "F") return end(412);
      files.set(to, files.get(p)); files.delete(p); return end(201);
    }
    if (req.method === "PROPFIND") {
      if (!files.has(p) && !folders.has(p)) return end(404);
      const one = (x) => `<D:response><D:href>/dav/Koofr/${esc(x)}${folders.has(x) ? "/" : ""}</D:href><D:propstat><D:prop>${folders.has(x) ? "<D:resourcetype><D:collection/></D:resourcetype>" : `<D:getcontentlength>${files.get(x).length}</D:getcontentlength>`}</D:prop></D:propstat></D:response>`;
      const inside = req.headers.depth === "1" ? [...folders, ...files.keys()].filter((x) => x && x !== p && parent(x) === p) : [];
      return end(207, { "Content-Type": "application/xml" }, `<D:multistatus xmlns:D="DAV:">${[p, ...inside].map(one).join("")}</D:multistatus>`);
    }
    end(405);
  });
  server.listen(port, "127.0.0.1");
  return state;
}
