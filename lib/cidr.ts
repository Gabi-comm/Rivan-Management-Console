/** IPv4 CIDR helpers (client + server safe). Addresses are unsigned 32-bit numbers. */

export type Cidr = { base: number; prefix: number };

export function ipToNumber(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

export function numberToIp(n: number): string {
  return [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");
}

export function parseCidr(text: string): Cidr | null {
  const m = text.trim().match(/^([\d.]+)\/(\d{1,2})$/);
  if (!m) return null;
  const base = ipToNumber(m[1]);
  const prefix = Number(m[2]);
  if (base === null || prefix > 32) return null;
  return { base, prefix };
}

export function cidrSize(c: Cidr): number {
  return 2 ** (32 - c.prefix);
}

export function formatCidr(c: Cidr): string {
  return `${numberToIp(c.base)}/${c.prefix}`;
}

/** True when the host bits are all zero (e.g. 10.0.0.0/16, not 10.0.1.0/16). */
export function isNetworkAddress(c: Cidr): boolean {
  return c.base % cidrSize(c) === 0;
}

export function contains(outer: Cidr, inner: Cidr): boolean {
  return inner.prefix >= outer.prefix && inner.base >= outer.base && inner.base + cidrSize(inner) <= outer.base + cidrSize(outer);
}

export function overlaps(a: Cidr, b: Cidr): boolean {
  return a.base < b.base + cidrSize(b) && b.base < a.base + cidrSize(a);
}

/** The n-th block of size /prefix inside `parent`. */
export function nthSubnet(parent: Cidr, prefix: number, n: number): Cidr {
  return { base: parent.base + n * 2 ** (32 - prefix), prefix };
}

/** "65,536 IPs" style label, or null when the text isn't a CIDR. */
export function ipCountLabel(text: string): string | null {
  const c = parseCidr(text);
  return c ? `${cidrSize(c).toLocaleString("en-US")} IPs` : null;
}

/** Validation used for VPC and subnet blocks: /16 to /28, valid network address. */
export function validateBlock(text: string): string | null {
  const c = parseCidr(text);
  if (!c) return "Enter a CIDR block like 10.0.0.0/16.";
  if (c.prefix < 16 || c.prefix > 28) return "CIDR block size must be between /16 and /28.";
  if (!isNetworkAddress(c)) {
    const fixed = formatCidr({ base: c.base - (c.base % cidrSize(c)), prefix: c.prefix });
    return `Not a network address. Did you mean ${fixed}?`;
  }
  return null;
}
