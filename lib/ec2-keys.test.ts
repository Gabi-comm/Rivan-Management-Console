import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateKeyPair, parsePublicKey } from "./ec2-keys";

function reader(blob: Buffer) {
  let offset = 0;
  return {
    uint32: () => { const n = blob.readUInt32BE(offset); offset += 4; return n; },
    field: () => { const n = blob.readUInt32BE(offset); offset += 4; const b = blob.subarray(offset, offset + n); offset += n; return b; },
    rest: () => blob.subarray(offset),
  };
}
const field = (b: Buffer | string) => { b = Buffer.from(b); const len = Buffer.alloc(4); len.writeUInt32BE(b.length); return Buffer.concat([len, b]); };

describe("EC2 SSH keys", () => {
  it.each(["rsa", "ed25519"] as const)("round trips %s fingerprints and strips comments", (keyType) => {
    const pair = generateKeyPair(keyType, "lab key");
    const parsed = parsePublicKey(`${pair.publicKey} lab key`);
    expect(parsed).toEqual({ keyType, publicKey: pair.publicKey, fingerprint: pair.fingerprint });
    const hash = createHash("sha256").update(Buffer.from(pair.publicKey.split(" ")[1], "base64")).digest("base64").replace(/=+$/, "");
    expect(pair.fingerprint).toBe(`SHA256:${hash}`);
  });
  it("exports an RSA PKCS#1 private key matching the SSH public half", () => {
    const pair = generateKeyPair("rsa", "lab");
    expect(pair.privateKey).toMatch(/^-----BEGIN RSA PRIVATE KEY-----/);
    const privateKey = createPrivateKey(pair.privateKey);
    expect(privateKey.asymmetricKeyDetails?.modulusLength).toBe(2048);
    const jwk = createPublicKey(privateKey).export({ format: "jwk" });
    const r = reader(Buffer.from(pair.publicKey.split(" ")[1], "base64"));
    expect(r.field().toString()).toBe("ssh-rsa");
    expect(r.field()).toEqual(Buffer.from(jwk.e!, "base64url"));
    const n = r.field(); expect(n[0]).toBe(0); expect(n.subarray(1)).toEqual(Buffer.from(jwk.n!, "base64url"));
    expect(r.rest()).toHaveLength(0);
  });
  it("writes an unencrypted OpenSSH ED25519 private key with matching public key and valid padding", () => {
    const pair = generateKeyPair("ed25519", "lab key");
    const lines = pair.privateKey.trim().split("\n");
    expect(lines[0]).toBe("-----BEGIN OPENSSH PRIVATE KEY-----");
    expect(lines.slice(1, -2).every((l) => l.length === 70)).toBe(true);
    const decoded = Buffer.from(lines.slice(1, -1).join(""), "base64");
    expect(decoded.subarray(0, 15).toString()).toBe("openssh-key-v1\0");
    const r = reader(decoded.subarray(15));
    expect(r.field().toString()).toBe("none"); expect(r.field().toString()).toBe("none");
    expect(r.field()).toHaveLength(0); expect(r.uint32()).toBe(1);
    const pub = r.field(); expect(pub).toEqual(Buffer.from(pair.publicKey.split(" ")[1], "base64"));
    const section = r.field(); expect(section.length % 8).toBe(0); expect(r.rest()).toHaveLength(0);
    const p = reader(section); expect(p.uint32()).toBe(p.uint32()); expect(p.field().toString()).toBe("ssh-ed25519");
    const rawPub = p.field(); expect(rawPub).toHaveLength(32);
    const pubReader = reader(pub); pubReader.field(); expect(rawPub).toEqual(pubReader.field());
    const secret = p.field(); expect(secret).toHaveLength(64); expect(secret.subarray(32)).toEqual(rawPub);
    const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), secret.subarray(0, 32)]);
    const derived = createPublicKey(createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" })).export({ format: "jwk" });
    expect(Buffer.from(derived.x!, "base64url")).toEqual(rawPub);
    expect(p.field().toString()).toBe("lab key");
    const padding = p.rest(); expect(padding.length).toBeGreaterThan(0); expect([...padding]).toEqual(Array.from({ length: padding.length }, (_, i) => i + 1));
  });
  it("rejects private keys, unsupported types, bad base64 and mismatched blobs", () => {
    expect(() => parsePublicKey("-----BEGIN PRIVATE KEY-----")).toThrow("That's a private key. Paste the public key (the .pub file).");
    expect(() => parsePublicKey("ssh-dss AAAA")).toThrow(/RSA or ED25519/);
    for (const value of ["ssh-rsa !!!", "ssh-rsa A", "ssh-rsa AAA=", "ssh-rsa AAAA="]) expect(() => parsePublicKey(value)).toThrow();
    const pair = generateKeyPair("ed25519", "lab");
    expect(() => parsePublicKey(pair.publicKey.replace("ssh-ed25519", "ssh-rsa"))).toThrow(/does not match/);
    expect(() => parsePublicKey(`ssh-ed25519 ${Buffer.concat([field("ssh-ed25519"), field(Buffer.alloc(31))]).toString("base64")}`)).toThrow(/32 bytes/);
  });
  it("rejects RSA keys smaller than 2048 bits", () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const jwk = publicKey.export({ format: "jwk" });
    const blob = Buffer.concat([field("ssh-rsa"), field(Buffer.from(jwk.e!, "base64url")), field(Buffer.concat([Buffer.from([0]), Buffer.from(jwk.n!, "base64url")]))]);
    expect(() => parsePublicKey(`ssh-rsa ${blob.toString("base64")}`)).toThrow(/2048 and 16384/);
  });
});
