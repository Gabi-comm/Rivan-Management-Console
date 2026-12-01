import { body, iamRoute } from "@/lib/iam-api";
import { resourceFindings, unusedFindings } from "@/lib/iam-analyzer";
import { getSettings, IamError, updateSettings } from "@/lib/iam-store";

export const runtime = "nodejs";

/** Access Analyzer: external-access findings, unused-access findings and the analyzer itself. */
export async function GET() {
  return iamRoute((a) => ({ analyzer: getSettings(a).analyzer, resource: resourceFindings(a), unused: unusedFindings(a) }));
}

/** Create or update the unused-access analyzer ({ name, unusedAccessDays }), or delete it ({ delete: true }). */
export async function PUT(req: Request) {
  return iamRoute(async (a) => {
    const b = await body(req);
    if (b.delete === true) return updateSettings(a, { analyzer: null });
    const name = String(b.name ?? "").trim();
    if (!/^[A-Za-z][\w.-]{0,254}$/.test(name)) throw new IamError("Start with a letter; use letters, numbers, periods, hyphens and underscores.", 400, "ValidationError", { name: "Enter a valid analyzer name." });
    const days = Number(b.unusedAccessDays ?? 90);
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new IamError("Tracking period must be 1-365 days.", 400, "ValidationError", { unusedAccessDays: "Use 1-365 days." });
    const prev = getSettings(a).analyzer;
    return updateSettings(a, { analyzer: { name, unusedAccessDays: days, createdAt: prev?.createdAt ?? Date.now() } });
  });
}
