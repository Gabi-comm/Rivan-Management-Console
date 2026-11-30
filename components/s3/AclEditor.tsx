"use client";

import { useState } from "react";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import type { Acl, AclGrant, AclGrantee, AclPermission } from "@/lib/s3-types";
import { btn, field } from "@/components/vpc/styles";

type Scope = "bucket" | "object";

type GranteeRow = {
  key: string;
  label: string;
  sublabel?: string;
  grantee: AclGrantee;
  removable?: boolean;
  isOwner?: boolean;
  isPublic?: boolean;
};

function granteeKey(g: AclGrantee): string {
  return g.type === "Group" ? `group:${g.group}` : `user:${g.id}`;
}

function hasPerm(grants: AclGrant[], g: AclGrantee, perm: AclPermission): boolean {
  const k = granteeKey(g);
  return grants.some((gr) => granteeKey(gr.grantee) === k && (gr.permission === perm || gr.permission === "FULL_CONTROL"));
}

function togglePerm(grants: AclGrant[], g: AclGrantee, perm: AclPermission, on: boolean, scope: Scope): AclGrant[] {
  const k = granteeKey(g);
  const allPerms: AclPermission[] =
    scope === "bucket" ? ["READ", "WRITE", "READ_ACP", "WRITE_ACP"] : ["READ", "READ_ACP", "WRITE_ACP"];
  // Expand any FULL_CONTROL into explicit permissions for this grantee before toggling
  const expanded: AclGrant[] = [];
  for (const gr of grants) {
    if (granteeKey(gr.grantee) === k && gr.permission === "FULL_CONTROL") {
      for (const p of allPerms) {
        expanded.push({ grantee: gr.grantee, permission: p });
      }
    } else {
      expanded.push(gr);
    }
  }
  const filtered = expanded.filter((gr) => !(granteeKey(gr.grantee) === k && gr.permission === perm));
  if (on) {
    filtered.push({ grantee: g, permission: perm });
  }
  return filtered;
}

/** Read-only summary table of a bucket or object ACL. */
export function AclSummaryTable({ acl, scope }: { acl: Acl; scope: Scope }) {
  const rows = buildRows(acl, scope, []);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[540px] text-sm">
        <thead>
          <tr className="border-b border-[#c6c6cd] text-left">
            <th className="py-2 pr-4 font-bold">Grantee</th>
            <th className="py-2 pr-4 font-bold">{scope === "bucket" ? "Objects" : "Object"}</th>
            <th className="py-2 font-bold">{scope === "bucket" ? "Bucket ACL" : "Object ACL"}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const read = hasPerm(acl.grants, row.grantee, "READ");
            const write = scope === "bucket" && hasPerm(acl.grants, row.grantee, "WRITE");
            const readAcp = hasPerm(acl.grants, row.grantee, "READ_ACP");
            const writeAcp = hasPerm(acl.grants, row.grantee, "WRITE_ACP");
            const objLabels = [read ? (scope === "bucket" ? "List" : "Read") : "", write ? "Write" : ""].filter(
              Boolean,
            );
            const aclLabels = [readAcp ? "Read" : "", writeAcp ? "Write" : ""].filter(Boolean);
            return (
              <tr key={row.key} className="border-b border-line last:border-0">
                <td className="py-2 pr-4">
                  <div className="font-medium text-[#0f141a]">{row.label}</div>
                  {row.sublabel && <div className="font-mono text-xs text-muted">{row.sublabel}</div>}
                </td>
                <td className="py-2 pr-4 text-xs text-[#414d5c]">{objLabels.join(", ") || "–"}</td>
                <td className="py-2 text-xs text-[#414d5c]">{aclLabels.join(", ") || "–"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function buildRows(acl: Acl, scope: Scope, extraUsers: { id: string; displayName: string }[]): GranteeRow[] {
  const ownerGrantee: AclGrantee = {
    type: "CanonicalUser",
    id: acl.ownerId,
    displayName: acl.ownerDisplayName || "Owner",
  };
  const rows: GranteeRow[] = [
    {
      key: granteeKey(ownerGrantee),
      label: scope === "bucket" ? "Bucket owner (your AWS account)" : "Object owner (your AWS account)",
      sublabel: acl.ownerId,
      grantee: ownerGrantee,
      isOwner: true,
    },
    {
      key: "group:AllUsers",
      label: "Everyone (public access)",
      grantee: { type: "Group", group: "AllUsers" },
      isPublic: true,
    },
    {
      key: "group:AuthenticatedUsers",
      label: "Authenticated users group (anyone with an AWS account)",
      grantee: { type: "Group", group: "AuthenticatedUsers" },
      isPublic: true,
    },
  ];
  if (scope === "bucket") {
    rows.push({
      key: "group:LogDelivery",
      label: "S3 log delivery group",
      grantee: { type: "Group", group: "LogDelivery" },
    });
  }

  const seen = new Set(rows.map((r) => r.key));
  for (const gr of acl.grants) {
    if (gr.grantee.type === "CanonicalUser") {
      const k = granteeKey(gr.grantee);
      if (!seen.has(k)) {
        seen.add(k);
        rows.push({
          key: k,
          label: gr.grantee.displayName || "External AWS account",
          sublabel: gr.grantee.id,
          grantee: gr.grantee,
          removable: true,
        });
      }
    }
  }
  for (const u of extraUsers) {
    const g: AclGrantee = { type: "CanonicalUser", id: u.id, displayName: u.displayName };
    const k = granteeKey(g);
    if (!seen.has(k)) {
      seen.add(k);
      rows.push({
        key: k,
        label: u.displayName || "External AWS account",
        sublabel: u.id,
        grantee: g,
        removable: true,
      });
    }
  }
  return rows;
}

export function aclGrantsPublic(acl: Acl): boolean {
  return acl.grants.some(
    (g) => g.grantee.type === "Group" && (g.grantee.group === "AllUsers" || g.grantee.group === "AuthenticatedUsers"),
  );
}

/** Interactive AWS-style ACL editor for buckets and objects. */
export function AclEditor({
  value,
  onChange,
  scope,
  publicAck,
  onPublicAckChange,
  ackError,
}: {
  value: Acl;
  onChange: (next: Acl) => void;
  scope: Scope;
  publicAck: boolean;
  onPublicAckChange: (v: boolean) => void;
  ackError?: string;
}) {
  const [extraUsers, setExtraUsers] = useState<{ id: string; displayName: string }[]>([]);
  const [newGranteeId, setNewGranteeId] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  const rows = buildRows(value, scope, extraUsers);
  const isPublic = aclGrantsPublic(value);

  function addGrantee() {
    setAddError(null);
    const trimmed = newGranteeId.trim();
    if (!trimmed) {
      setAddError("Enter a 64-character canonical user ID or a 12-digit Rivan account ID.");
      return;
    }
    if (!/^\d{12}$/.test(trimmed) && !/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      setAddError("Must be a 12-digit account ID or a 64-character hex canonical user ID.");
      return;
    }
    const normalized = /^\d{12}$/.test(trimmed) ? trimmed : trimmed.toLowerCase();
    if (normalized === value.ownerId) {
      setAddError("The owner is already listed above.");
      return;
    }
    if (rows.some((r) => r.key === `user:${normalized}`)) {
      setAddError("This grantee is already listed.");
      return;
    }
    setExtraUsers((prev) => [
      ...prev,
      { id: normalized, displayName: /^\d{12}$/.test(normalized) ? `Account ${normalized}` : "External account" },
    ]);
    setNewGranteeId("");
  }

  function removeGrantee(g: AclGrantee) {
    const k = granteeKey(g);
    setExtraUsers((prev) => prev.filter((u) => `user:${u.id}` !== k));
    onChange({
      ...value,
      grants: value.grants.filter((gr) => granteeKey(gr.grantee) !== k),
    });
  }

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[600px] text-sm">
          <thead>
            <tr className="border-b border-[#c6c6cd] bg-[#f9f9fa] text-left">
              <th className="px-3 py-2 font-bold">Grantee</th>
              <th className="px-3 py-2 font-bold">{scope === "bucket" ? "Objects" : "Object"}</th>
              <th className="px-3 py-2 font-bold">{scope === "bucket" ? "Bucket ACL" : "Object ACL"}</th>
              <th className="w-12 px-2 py-2" aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const read = hasPerm(value.grants, row.grantee, "READ");
              const write = scope === "bucket" && hasPerm(value.grants, row.grantee, "WRITE");
              const readAcp = hasPerm(value.grants, row.grantee, "READ_ACP");
              const writeAcp = hasPerm(value.grants, row.grantee, "WRITE_ACP");
              return (
                <tr key={row.key} className="border-b border-line last:border-0">
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-[#0f141a]">{row.label}</div>
                    {row.sublabel && <div className="break-all font-mono text-[11px] text-muted">{row.sublabel}</div>}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-3 text-xs">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          disabled={row.isOwner}
                          checked={row.isOwner ? true : read}
                          onChange={(e) =>
                            onChange({
                              ...value,
                              grants: togglePerm(value.grants, row.grantee, "READ", e.target.checked, scope),
                            })
                          }
                        />
                        {scope === "bucket" ? "List" : "Read"}
                      </label>
                      {scope === "bucket" && (
                        <label className="inline-flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            disabled={row.isOwner}
                            checked={row.isOwner ? true : write}
                            onChange={(e) =>
                              onChange({
                                ...value,
                                grants: togglePerm(value.grants, row.grantee, "WRITE", e.target.checked, scope),
                              })
                            }
                          />
                          Write
                        </label>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-3 text-xs">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          disabled={row.isOwner}
                          checked={row.isOwner ? true : readAcp}
                          onChange={(e) =>
                            onChange({
                              ...value,
                              grants: togglePerm(value.grants, row.grantee, "READ_ACP", e.target.checked, scope),
                            })
                          }
                        />
                        Read
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          disabled={row.isOwner}
                          checked={row.isOwner ? true : writeAcp}
                          onChange={(e) =>
                            onChange({
                              ...value,
                              grants: togglePerm(value.grants, row.grantee, "WRITE_ACP", e.target.checked, scope),
                            })
                          }
                        />
                        Write
                      </label>
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    {row.removable && (
                      <button
                        type="button"
                        onClick={() => removeGrantee(row.grantee)}
                        aria-label={`Remove grantee ${row.sublabel ?? row.label}`}
                        className="rounded p-1 text-muted hover:bg-black/5 hover:text-[#db0000]"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Add external account grantee */}
      <div className="rounded-xl border border-line bg-[#f9f9fa] p-3.5">
        <div className="text-sm font-bold">Access for other AWS accounts</div>
        <p className="mt-0.5 text-xs text-[#414d5c]">
          Grant permissions to another Rivan account by entering its 64-character canonical user ID or 12-digit account
          ID.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="text"
            aria-label="Canonical user ID or 12-digit account ID"
            className={`${field} min-w-[220px] flex-1 font-mono text-xs`}
            placeholder="Canonical ID (64 hex) or 12-digit account ID"
            value={newGranteeId}
            onChange={(e) => setNewGranteeId(e.target.value)}
          />
          <button type="button" className={btn} onClick={addGrantee}>
            <Plus size={14} aria-hidden /> Add grantee
          </button>
        </div>
        {addError && <p className="mt-1.5 text-xs text-[#db0000]">{addError}</p>}
      </div>

      {isPublic && (
        <div role="alert" className="rounded-xl border border-[#d4a017] bg-[#fffce9] p-3.5 text-sm text-[#664900]">
          <p className="flex items-start gap-2 font-bold">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
            Granting public access through ACLs
          </p>
          <p className="mt-1 text-xs">
            Everyone or Authenticated users group grants make this {scope} publicly accessible if Block Public Access
            does not block or ignore public ACLs.
          </p>
          <label className="mt-2 flex cursor-pointer items-start gap-2 text-sm font-medium text-[#0f141a]">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={publicAck}
              onChange={(e) => onPublicAckChange(e.target.checked)}
            />
            <span>I understand the effects of these changes on my objects and buckets.</span>
          </label>
          {ackError && <p className="mt-1 text-xs font-bold text-[#db0000]">{ackError}</p>}
        </div>
      )}
    </div>
  );
}
