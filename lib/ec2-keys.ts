import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";

const uint32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const field = (value: string | Buffer): Buffer => {
  const b = typeof value === "string" ? Buffer.from(value) : value;
  return Buffer.concat([uint32(b.length), b]);
};
const fingerprint = (blob: Buffer) =>
  `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
const mpint = (b: Buffer) => field(b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);

/** Generate an SSH key pair with a SHA256 fingerprint; private material is returned only. */
export function generateKeyPair(
  keyType: "rsa" | "ed25519",
  comment: string,
): { privateKey: string; publicKey: string; fingerprint: string } {
  if (keyType !== "rsa" && keyType !== "ed25519") throw new Error("Choose RSA or ED25519.");
  const pair =
    keyType === "rsa" ? generateKeyPairSync("rsa", { modulusLength: 2048 }) : generateKeyPairSync("ed25519");
  const jwk = pair.privateKey.export({ format: "jwk" });
  let blob: Buffer;
  let privateKey: string;
  if (keyType === "rsa") {
    blob = Buffer.concat([
      field("ssh-rsa"),
      mpint(Buffer.from(jwk.e!, "base64url")),
      mpint(Buffer.from(jwk.n!, "base64url")),
    ]);
    privateKey = pair.privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  } else {
    const pk = Buffer.from(jwk.x!, "base64url");
    const seed = Buffer.from(jwk.d!, "base64url");
    blob = Buffer.concat([field("ssh-ed25519"), field(pk)]);
    const check = randomBytes(4);
    let section = Buffer.concat([
      check,
      check,
      field("ssh-ed25519"),
      field(pk),
      field(Buffer.concat([seed, pk])),
      field(comment),
    ]);
    const padding = Buffer.from(Array.from({ length: 8 - (section.length % 8) }, (_, i) => i + 1));
    section = Buffer.concat([section, padding]);
    const encoded = Buffer.concat([
      Buffer.from("openssh-key-v1\0"),
      field("none"),
      field("none"),
      field(""),
      uint32(1),
      field(blob),
      field(section),
    ]).toString("base64");
    privateKey = `-----BEGIN OPENSSH PRIVATE KEY-----\n${encoded.match(/.{1,70}/g)!.join("\n")}\n-----END OPENSSH PRIVATE KEY-----\n`;
  }
  return {
    privateKey,
    publicKey: `${keyType === "rsa" ? "ssh-rsa" : "ssh-ed25519"} ${blob.toString("base64")}`,
    fingerprint: fingerprint(blob),
  };
}

/** Validate an RSA or ED25519 public key and normalize its encoding and fingerprint. */
export function parsePublicKey(text: string): {
  keyType: "rsa" | "ed25519";
  publicKey: string;
  fingerprint: string;
} {
  if (typeof text !== "string") throw new Error("Paste an RSA or ED25519 public key.");
  if (text.includes("PRIVATE KEY"))
    throw new Error("That's a private key. Paste the public key (the .pub file).");
  const [prefix, encoded] = text.trim().split(/\s+/);
  if (prefix !== "ssh-rsa" && prefix !== "ssh-ed25519") throw new Error("Use an RSA or ED25519 public key.");
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1)
    throw new Error("The public key has invalid base64 data.");
  const blob = Buffer.from(encoded, "base64");
  if (blob.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, ""))
    throw new Error("The public key has invalid base64 data.");
  if (encoded.includes("=") && blob.toString("base64") !== encoded)
    throw new Error("The public key has invalid base64 padding.");
  let offset = 0;
  const read = () => {
    if (offset + 4 > blob.length) throw new Error("The public key is incomplete.");
    const size = blob.readUInt32BE(offset);
    offset += 4;
    if (size > blob.length - offset) throw new Error("The public key is incomplete.");
    const value = blob.subarray(offset, offset + size);
    offset += size;
    return value;
  };
  if (read().toString() !== prefix) throw new Error("The public key type does not match its contents.");
  if (prefix === "ssh-ed25519") {
    if (read().length !== 32) throw new Error("ED25519 public keys must contain 32 bytes.");
  } else {
    const e = read();
    const n = read();
    const validMpint = (b: Buffer) =>
      b.length > 0 && !(b[0] & 0x80) && (b[0] !== 0 || (b.length > 1 && !!(b[1] & 0x80)));
    if (!validMpint(e) || !validMpint(n) || e.length > 8) throw new Error("The RSA public key is invalid.");
    const modulus = n[0] === 0 ? n.subarray(1) : n;
    const bits = (modulus.length - 1) * 8 + (32 - Math.clz32(modulus[0]));
    if (bits < 2048 || bits > 16384) throw new Error("RSA public keys must be between 2048 and 16384 bits.");
    const exponent = BigInt(`0x${e.toString("hex")}`);
    if (exponent < BigInt(3) || exponent % BigInt(2) !== BigInt(1) || !(modulus[modulus.length - 1] & 1))
      throw new Error("The RSA public key is invalid.");
  }
  if (offset !== blob.length) throw new Error("The public key contains unexpected data.");
  return {
    keyType: prefix === "ssh-rsa" ? "rsa" : "ed25519",
    publicKey: `${prefix} ${blob.toString("base64")}`,
    fingerprint: fingerprint(blob),
  };
}
