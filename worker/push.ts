// Web push: message encryption (RFC 8291) and sender identity (RFC 8292).
import { b64url, unb64url, utf8 } from "./crypto";

export interface Subscription { endpoint: string; keys: { p256dh: string; auth: string } }
export interface Vapid { pub: string; key: JsonWebKey }

export async function newVapid(): Promise<Vapid> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    pub: b64url((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    key: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey,
  };
}

function join(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

export async function encrypt(sub: Subscription, text: string): Promise<Uint8Array> {
  const theirs = unb64url(sub.keys.p256dh);
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const ours = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const peer = await crypto.subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(
    // The Workers types call this field "$public"; the platform calls it "public".
    await crypto.subtle.deriveBits({ name: "ECDH", public: peer } as unknown as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256),
  );
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(unb64url(sub.keys.auth), shared, join(utf8("WebPush: info\0"), theirs, ours), 32);
  const [cek, nonce] = await Promise.all([
    hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16),
    hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12),
  ]);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, join(utf8(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, body);
}

export async function authorization(endpoint: string, vapid: Vapid, contact: string): Promise<string> {
  const part = (o: object) => b64url(utf8(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact,
  })}`;
  const key = await crypto.subtle.importKey("jwk", vapid.key, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(unsigned));
  return `vapid t=${unsigned}.${b64url(sig)}, k=${vapid.pub}`;
}

/** "gone" means the device no longer accepts notifications and should be forgotten. */
export async function send(sub: Subscription, vapid: Vapid, contact: string, message: object): Promise<"ok" | "gone" | "failed"> {
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: await authorization(sub.endpoint, vapid, contact),
        "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "14400", Urgency: "high",
      },
      body: await encrypt(sub, JSON.stringify(message)),
    });
    if (res.ok) return "ok";
    console.warn("push refused", res.status, (await res.text()).slice(0, 200));
    return res.status === 404 || res.status === 410 ? "gone" : "failed";
  } catch (e) {
    console.warn("push failed", String(e));
    return "failed";
  }
}
