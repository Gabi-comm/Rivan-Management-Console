import { createHash } from "node:crypto";
import type { ChecksumAlgorithm } from "./s3-types";
import { S3Error } from "./s3-validation";
const POLYNOMIALS = {
  CRC32: { bits: 32, polynomial: BigInt("0xedb88320") },
  CRC32C: { bits: 32, polynomial: BigInt("0x82f63b78") },
  CRC64NVME: { bits: 64, polynomial: BigInt("0x9a6c9329ac4bc9b5") },
};
const tables = new Map<string, bigint[]>();

/** Streaming AWS checksum calculator; CRC output is big-endian base64. */
export function checksummer(algorithm: ChecksumAlgorithm) {
  if (algorithm === "SHA1" || algorithm === "SHA256") {
    const hash = createHash(algorithm.toLowerCase());
    return {
      update: (bytes: Uint8Array) => {
        hash.update(bytes);
      },
      digest: () => hash.digest("base64"),
    };
  }
  const spec = POLYNOMIALS[algorithm];
  if (!spec) {
    throw new S3Error("Unsupported checksum algorithm.");
  }
  let table = tables.get(algorithm);
  if (!table) {
    table = Array.from({ length: 256 }, (_, i) => {
      let c = BigInt(i);
      for (let bit = 0; bit < 8; bit++) {
        c = c & BigInt("1") ? (c >> BigInt("1")) ^ spec.polynomial : c >> BigInt("1");
      }
      return c;
    });
    tables.set(algorithm, table);
  }
  const mask = (BigInt("1") << BigInt(spec.bits)) - BigInt("1");
  let crc = mask;
  return {
    update(bytes: Uint8Array) {
      for (const byte of bytes) {
        crc = table![Number((crc ^ BigInt(byte)) & BigInt("255"))] ^ (crc >> BigInt("8"));
      }
    },
    digest() {
      return Buffer.from((crc ^ mask).toString(16).padStart(spec.bits / 4, "0"), "hex").toString("base64");
    },
  };
}

export function checksum(algorithm: ChecksumAlgorithm, bytes: Uint8Array) {
  const hash = checksummer(algorithm);
  hash.update(bytes);
  return hash.digest();
}
