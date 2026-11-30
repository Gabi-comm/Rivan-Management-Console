import { getAccount } from "@/lib/session";
import { createExportTask, listExportTasks } from "@/lib/rds-exports";
import { s3Error } from "@/lib/s3-http";
import { parentRegion } from "@/lib/vpc-plan";
export const runtime = "nodejs";
/** Start an export from an owned regional RDS snapshot. */
export async function POST(req: Request) {
  try {
    const account = await getAccount();
    if (!account) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    return Response.json(await createExportTask(account, parentRegion(account.region), await req.json()));
  } catch (e) {
    return s3Error(e);
  }
}

/** List and settle the account's regional export tasks. */
export async function GET() {
  try {
    const account = await getAccount();
    if (!account) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    return Response.json(listExportTasks(account, parentRegion(account.region)));
  } catch (e) {
    return s3Error(e);
  }
}
