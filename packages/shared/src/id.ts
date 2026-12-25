/**
 * RFC 9562 UUIDv7 generator using Web Crypto API (Workers / Node / Browser compatible).
 * Time-ordered for B-tree index locality in D1/SQLite and safe for offline client ID generation.
 */
let lastMs = 0;
let lastSeq = 0;

export function generateId(): string {
  const now = Date.now();
  if (now === lastMs) {
    lastSeq = (lastSeq + 1) & 0x0fff;
  } else {
    lastMs = now;
    const randInit = new Uint8Array(2);
    crypto.getRandomValues(randInit);
    lastSeq = ((randInit[0]! << 8) | randInit[1]!) & 0x0fff;
  }

  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);

  // 48-bit big-endian Unix timestamp in milliseconds
  let ts = BigInt(now);
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(ts & 0xffn);
    ts >>= 8n;
  }

  // Version 7 (0111) + 12-bit monotonic sequence
  bytes[6] = 0x70 | ((lastSeq >> 8) & 0x0f);
  bytes[7] = lastSeq & 0xff;

  // Variant RFC 4122 (10xxxxxx)
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function randomToken(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomNumericCode(digits = 6): string {
  const bytes = new Uint8Array(digits);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < digits; i++) {
    out += String(bytes[i]! % 10);
  }
  return out;
}
