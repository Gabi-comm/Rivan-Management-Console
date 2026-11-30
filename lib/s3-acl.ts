import "server-only";
import { createHash } from "node:crypto";
import { db } from "./db";
import type { Acl, AclPermission, BlockPublicAccess, CannedAcl } from "./s3-types";
import { S3Error, invalid } from "./s3-validation";

/** Stable AWS-style canonical identity, independent of mutable account names. */
export function canonicalUserId(accountId: string) {
  return createHash("sha256").update(`rivan:s3:canonical:${accountId}`).digest("hex");
}

export function privateAcl(accountId: string): Acl {
  const id = canonicalUserId(accountId);
  return {
    ownerId: id,
    ownerDisplayName: accountId,
    grants: [{ grantee: { type: "CanonicalUser", id, displayName: accountId }, permission: "FULL_CONTROL" }],
  };
}

export function publicAcl(acl: Acl) {
  return acl.grants.some(
    (g) => g.grantee.type === "Group" && ["AllUsers", "AuthenticatedUsers"].includes(g.grantee.group),
  );
}

export function normalizeAcl(
  input: Acl | CannedAcl,
  owner: string,
  bucketOwner: string,
  bpa: BlockPublicAccess,
): Acl {
  let acl: Acl;
  if (typeof input === "string") {
    if (
      ![
        "private",
        "public-read",
        "public-read-write",
        "authenticated-read",
        "bucket-owner-read",
        "bucket-owner-full-control",
      ].includes(input)
    )
      invalid("acl", "Unsupported canned ACL.");
    acl = privateAcl(owner);
    if (input === "public-read" || input === "public-read-write" || input === "authenticated-read") {
      acl.grants.push({
        grantee: { type: "Group", group: input === "authenticated-read" ? "AuthenticatedUsers" : "AllUsers" },
        permission: "READ",
      });
      if (input === "public-read-write")
        acl.grants.push({ grantee: { type: "Group", group: "AllUsers" }, permission: "WRITE" });
    }
    if (input.startsWith("bucket-owner-"))
      acl.grants.push({
        grantee: { type: "CanonicalUser", id: canonicalUserId(bucketOwner), displayName: bucketOwner },
        permission: input === "bucket-owner-read" ? "READ" : "FULL_CONTROL",
      });
  } else {
    if (!input || !Array.isArray(input.grants) || input.grants.length > 100)
      invalid("acl", "Use at most 100 ACL grants.");
    acl = {
      ...privateAcl(owner),
      grants: input.grants.map((g) => {
        if (!g || !["FULL_CONTROL", "READ", "WRITE", "READ_ACP", "WRITE_ACP"].includes(g.permission))
          invalid("acl", "Invalid ACL permission.");
        if (g.grantee?.type === "Group") {
          if (!["AllUsers", "AuthenticatedUsers", "LogDelivery"].includes(g.grantee.group))
            invalid("acl", "Invalid ACL group.");
          return g;
        }
        if (g.grantee?.type !== "CanonicalUser") invalid("acl", "Invalid ACL grantee.");
        let id = g.grantee.id;
        if (/^\d{12}$/.test(id)) {
          if (!db.prepare("SELECT 1 FROM accounts WHERE account_id = ?").get(id))
            invalid("acl", "Account does not exist.");
          id = canonicalUserId(id);
        }
        if (!/^[a-f0-9]{64}$/.test(id)) invalid("acl", "Canonical user IDs require 64 hex characters.");
        return { ...g, grantee: { ...g.grantee, id } };
      }),
    };
  }
  if (bpa.blockPublicAcls && publicAcl(acl))
    throw new S3Error("Block Public Access: public ACLs are blocked.", 403);
  return acl;
}

export function aclAllows(
  acl: Acl,
  permission: AclPermission,
  accountId: string | undefined,
  ignorePublic: boolean,
) {
  const id = accountId ? canonicalUserId(accountId) : undefined;
  return (
    id === acl.ownerId ||
    acl.grants.some((g) => {
      if (g.permission !== permission && g.permission !== "FULL_CONTROL") return false;
      if (g.grantee.type === "CanonicalUser") return g.grantee.id === id;
      if (ignorePublic) return false;
      return g.grantee.group === "AllUsers" || (g.grantee.group === "AuthenticatedUsers" && !!accountId);
    })
  );
}
