/**
 * Lexicographical Fractional Indexing (base-62, ASCII-ordered: 0-9 < A-Z < a-z)
 * Enables O(1) drag-and-drop document reordering without re-indexing sibling rows in D1.
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length; // 62
const ZERO = DIGITS[0]!; // '0'
const MID_INDEX = Math.floor(BASE / 2); // 31 -> 'V'

function validateOrderKey(key: string): void {
  if (!key || key.length === 0) {
    throw new Error('Order key must not be empty');
  }
  for (let i = 0; i < key.length; i++) {
    if (DIGITS.indexOf(key[i]!) === -1) {
      throw new Error(`Invalid character "${key[i]}" in order key "${key}"`);
    }
  }
}

function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) {
    throw new Error(`Invalid order range: "${a}" >= "${b}"`);
  }

  let i = 0;
  let result = '';

  while (true) {
    const aChar = i < a.length ? a[i]! : ZERO;
    const aIdx = DIGITS.indexOf(aChar);
    const bIdx = b !== null && i < b.length ? DIGITS.indexOf(b[i]!) : BASE;

    if (bIdx - aIdx > 1) {
      const mid = Math.floor((aIdx + bIdx) / 2);
      return result + DIGITS[mid]!;
    }

    result += aChar;
    if (b !== null && i < b.length && bIdx > aIdx) {
      // aChar < bChar with gap === 1; from next position onward, b has no upper constraint
      return result + midpoint(a.slice(i + 1), null);
    }
    i++;
  }
}

/**
 * Generates an order key strictly between `prev` and `next` in ASCII lexicographical order.
 * - `generateKeyBetween(null, null)` -> initial key `"V"`
 * - `generateKeyBetween("V", null)` -> key strictly greater than `"V"`
 * - `generateKeyBetween(null, "V")` -> key strictly less than `"V"`
 * - `generateKeyBetween("V", "W")` -> key strictly between `"V"` and `"W"` (e.g. `"VV"`)
 */
export function generateKeyBetween(prev: string | null | undefined, next: string | null | undefined): string {
  const a = prev ?? null;
  const b = next ?? null;

  if (a !== null) validateOrderKey(a);
  if (b !== null) validateOrderKey(b);
  if (a !== null && b !== null && a >= b) {
    throw new Error(`Expected prev < next, got "${a}" >= "${b}"`);
  }

  if (a === null && b === null) {
    return DIGITS[MID_INDEX]!;
  }

  if (a === null && b !== null) {
    // Generate key strictly smaller than b
    let i = 0;
    while (i < b.length && b[i] === ZERO) {
      i++;
    }
    if (i === b.length) {
      throw new Error(`Cannot generate key smaller than minimal key "${b}"`);
    }
    const bIdx = DIGITS.indexOf(b[i]!);
    if (bIdx > 1) {
      return b.slice(0, i) + DIGITS[Math.floor(bIdx / 2)]!;
    }
    // b[i] === '1': prepend '0' and append midpoint
    return b.slice(0, i) + ZERO + DIGITS[MID_INDEX]!;
  }

  if (a !== null && b === null) {
    // Generate key strictly greater than a
    const lastIdx = DIGITS.indexOf(a[0]!);
    if (lastIdx < BASE - 1) {
      return DIGITS[Math.ceil((lastIdx + BASE - 1) / 2)]!;
    }
    return midpoint(a, null);
  }

  return midpoint(a!, b!);
}

export function generateNKeysBetween(
  prev: string | null | undefined,
  next: string | null | undefined,
  count: number,
): string[] {
  if (count <= 0) return [];
  if (count === 1) return [generateKeyBetween(prev, next)];
  const mid = generateKeyBetween(prev, next);
  const leftCount = Math.floor((count - 1) / 2);
  const rightCount = count - 1 - leftCount;
  return [
    ...generateNKeysBetween(prev, mid, leftCount),
    mid,
    ...generateNKeysBetween(mid, next, rightCount),
  ];
}
