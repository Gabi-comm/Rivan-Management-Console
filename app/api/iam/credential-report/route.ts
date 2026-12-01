import { listAccessKeys } from "@/lib/access-keys";
import { iamRoute } from "@/lib/iam-api";
import { listUsers } from "@/lib/iam-store";

export const runtime = "nodejs";

const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString().replace(/\.\d+Z$/, "+00:00") : "N/A");

/** Credential report CSV, in the column order of IAM's GetCredentialReport. */
export async function GET() {
  return iamRoute((a) => {
    const cols = [
      "user", "arn", "user_creation_time", "password_enabled", "password_last_used", "password_last_changed", "password_next_rotation",
      "mfa_active", "access_key_1_active", "access_key_1_last_rotated", "access_key_1_last_used_date",
      "access_key_2_active", "access_key_2_last_rotated", "access_key_2_last_used_date",
    ];
    type K = ReturnType<typeof listAccessKeys>[number];
    const keyCols = (k: K | undefined) => k ? [String(k.status === "Active"), iso(k.createdAt), iso(k.lastUsed?.at)] : ["false", "N/A", "N/A"];
    const root = listAccessKeys(a.id);
    const rows = [
      ["<root_account>", `arn:aws:iam::${a.accountId}:root`, iso(a.createdAt), "not_supported", "N/A", "not_supported", "not_supported", "false", ...keyCols(root[0]), ...keyCols(root[1])],
      ...listUsers(a).map((u) => {
        const keys = listAccessKeys(a.id, { type: "user", userName: u.name });
        return [u.name, u.arn, iso(u.createdAt), String(u.consolePassword), iso(u.lastActivity), u.consolePassword ? iso(u.createdAt) : "N/A", "N/A", "false", ...keyCols(keys[0]), ...keyCols(keys[1])];
      }),
    ];
    const cell = (c: string) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
    const csv = [cols, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
    return new Response(csv, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="status_reports_${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "no-store" },
    });
  });
}
