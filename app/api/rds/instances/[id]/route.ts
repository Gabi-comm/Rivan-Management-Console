import {
  createSnapshot, deleteInstance, instanceAction, list, modifyInstance, restoreSnapshot, type ModifyInput,
} from "@/lib/rds";
import { AgentError } from "@/lib/rds-agent";
import { getAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";
import { VpcInputError, getResource } from "@/lib/vpc-store";

function fail(err: unknown, what: string) {
  if (err instanceof VpcInputError) {
    return Response.json({ error: Object.values(err.errors)[0], errors: err.errors }, { status: err.errors.resource ? 404 : 400 });
  }
  if (err instanceof AgentError) return Response.json({ error: err.message }, { status: 502 });
  console.error(`[${what}]`, err);
  return Response.json({ error: "Something went wrong. Try again." }, { status: 500 });
}

type Body = {
  action?: "start" | "stop" | "reboot" | "snapshot" | "restore-latest";
  snapshotName?: string;
  identifier?: string;
  instanceClass?: string;
  password?: string;
  subnetGroupId?: string;
  public?: boolean;
};

/** Start, stop, reboot, take a snapshot, or restore the latest automated backup to a new instance. */
export async function POST(req: Request, ctx: RouteContext<"/api/rds/instances/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = ((await req.json().catch(() => null)) ?? {}) as Body;
  try {
    if (body.action === "snapshot") {
      const r = getResource(account.id, id);
      return Response.json(await createSnapshot(account, r?.region ?? "", id, String(body.snapshotName ?? ""), "manual"));
    }
    if (body.action === "restore-latest") {
      // id is the source instance (or a retained backup's instance id); restore its newest system snapshot.
      const src = getResource(account.id, id);
      const region = src?.region ?? parentRegion(account.region);
      const latest = list(account.id, region, "rds-snapshot")
        .filter((s) => s.data.instanceId === id && s.data.kind === "system")
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (!latest) return Response.json({ error: "There's no automated backup to restore yet." }, { status: 400 });
      const r = await restoreSnapshot(account, latest.id, {
        identifier: String(body.identifier ?? ""), engine: "", instanceClass: body.instanceClass, password: body.password,
        subnetGroupId: body.subnetGroupId, public: !!body.public,
      });
      return Response.json(r);
    }
    if (body.action === "start" || body.action === "stop" || body.action === "reboot") {
      await instanceAction(account, id, body.action);
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    return fail(err, "rds-action");
  }
}

/** Modify settings. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/rds/instances/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = ((await req.json().catch(() => null)) ?? {}) as ModifyInput;
  try {
    await modifyInstance(account, id, body);
    return Response.json({ ok: true });
  } catch (err) {
    return fail(err, "rds-modify");
  }
}

/** Delete, optionally with a final snapshot and retained automated backups. */
export async function DELETE(req: Request, ctx: RouteContext<"/api/rds/instances/[id]">) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = ((await req.json().catch(() => null)) ?? {}) as { finalSnapshotName?: string; retainBackups?: boolean };
  try {
    await deleteInstance(account, id, { finalSnapshotName: body.finalSnapshotName || undefined, retainBackups: !!body.retainBackups });
    return Response.json({ ok: true });
  } catch (err) {
    return fail(err, "rds-delete");
  }
}
