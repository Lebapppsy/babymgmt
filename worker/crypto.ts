export const utf8 = (s: string) => new TextEncoder().encode(s);

export function b64url(data: ArrayBuffer | Uint8Array): string {
  let s = "";
  for (const b of data instanceof Uint8Array ? data : new Uint8Array(data)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64url(s: string): Uint8Array {
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}
export const random = (bytes: number) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, utf8(text)));
}

/** Compares without giving away, through timing, how much matched. */
export async function same(a: string, b: string): Promise<boolean> {
  const key = random(16);
  const [x, y] = await Promise.all([hmac(key, a), hmac(key, b)]);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}
