// Koofr storage over WebDAV. Everything lives in one folder, "Home and baby".

export interface KoofrEnv { KOOFR_EMAIL?: string; KOOFR_PASSWORD?: string; KOOFR_URL?: string }
export interface Entry { name: string; size: number; dir: boolean }

export class KoofrError extends Error {
  constructor(public status: number, what: string) {
    super(
      status === 401 ? "Koofr did not accept the email or app password."
      : status === 507 ? "Your Koofr storage is full."
      : `Koofr could not ${what} (${status}).`,
    );
  }
}

export class Koofr {
  private base: string;
  private auth: string;
  private made = new Set<string>();

  constructor(env: KoofrEnv) {
    this.base = (env.KOOFR_URL ?? "https://app.koofr.net/dav/Koofr") + "/Home%20and%20baby";
    const pair = `${(env.KOOFR_EMAIL ?? "").trim()}:${cleanPassword(env.KOOFR_PASSWORD)}`;
    this.auth = "Basic " + btoa(String.fromCharCode(...new TextEncoder().encode(pair)));
  }

  private url = (path: string) => this.base + (path ? "/" + path.split("/").map(encodeURIComponent).join("/") : "");

  private call(method: string, path: string, init: { headers?: Record<string, string>; body?: BodyInit | null } = {}) {
    return fetch(this.url(path), { method, body: init.body, headers: { ...init.headers, Authorization: this.auth } });
  }

  async folder(path: string): Promise<void> {
    let at = "";
    for (const part of ["", ...path.split("/")]) {
      at = at ? `${at}/${part}` : part;
      if (this.made.has(at)) continue;
      const res = await this.call("MKCOL", at);
      await res.body?.cancel();
      if (!res.ok && res.status !== 405) throw new KoofrError(res.status, "make the folder");
      this.made.add(at);
    }
  }

  async exists(path: string): Promise<boolean> {
    const res = await this.call("PROPFIND", path, { headers: { Depth: "0" } });
    await res.body?.cancel();
    if (res.status === 404) return false;
    if (!res.ok) throw new KoofrError(res.status, "check the file");
    return true;
  }

  /** The same path, or "name (2).ext" and so on when something is already there. */
  async free(path: string): Promise<string> {
    const [, stem, ext] = /^(.*?)(\.[^./]{1,10})?$/.exec(path)!;
    for (let n = 1; n < 30; n++) {
      const p = n === 1 ? path : `${stem} (${n})${ext ?? ""}`;
      if (!(await this.exists(p))) return p;
    }
    return `${stem} ${Date.now()}${ext ?? ""}`;
  }

  async put(path: string, body: BodyInit | null, type: string, length?: number): Promise<void> {
    await this.folder(path.slice(0, path.lastIndexOf("/")));
    const headers: Record<string, string> = { "Content-Type": type };
    if (length !== undefined) headers["Content-Length"] = String(length);
    const res = await this.call("PUT", path, { body, headers });
    await res.body?.cancel();
    if (!res.ok) throw new KoofrError(res.status, "save the file");
  }

  async get(path: string, range?: string | null): Promise<Response> {
    const res = await this.call("GET", path, { headers: range ? { Range: range } : {} });
    if (!res.ok) { await res.body?.cancel(); throw new KoofrError(res.status, "open the file"); }
    return res;
  }

  async move(from: string, to: string): Promise<void> {
    await this.folder(to.slice(0, to.lastIndexOf("/")));
    const res = await this.call("MOVE", from, { headers: { Destination: this.url(to), Overwrite: "F" } });
    await res.body?.cancel();
    if (!res.ok) throw new KoofrError(res.status, "move the file");
  }

  async list(path: string): Promise<Entry[]> {
    const res = await this.call("PROPFIND", path, { headers: { Depth: "1" } });
    if (res.status === 404) { await res.body?.cancel(); return []; }
    if (!res.ok) { await res.body?.cancel(); throw new KoofrError(res.status, "list the folder"); }
    return parseList(await res.text());
  }
}

export const cleanPassword = (s?: string) => (s ?? "").replace(/\s+/g, "");

/** Reads a WebDAV listing. The first entry is the folder itself. */
export function parseList(xml: string): Entry[] {
  const unescape = (s: string) =>
    s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[\da-f]+);/gi, (_, e: string) =>
      e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" } as Record<string, string>)[e.toLowerCase()]);
  const tag = (s: string, name: string) => new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([^<]*)<`, "i").exec(s)?.[1];
  const out: Entry[] = [];
  for (const [, block] of xml.matchAll(/<(?:\w+:)?response\b[^>]*>([\s\S]*?)<\/(?:\w+:)?response>/gi)) {
    const href = unescape(tag(block, "href") ?? "").replace(/\/+$/, "");
    out.push({
      name: decodeURIComponent(href.slice(href.lastIndexOf("/") + 1)),
      size: Number(tag(block, "getcontentlength") ?? 0),
      dir: /<(?:\w+:)?collection\b/i.test(block),
    });
  }
  return out.slice(1);
}
