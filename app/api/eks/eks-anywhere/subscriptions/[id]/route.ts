import type { UpdateEksAnywhereSubscriptionInput } from "@/components/eks/eks-anywhere-types";
import {
  EksAnywhereError,
  cancelSubscription,
  getSubscription,
  updateSubscription,
} from "@/lib/eks-anywhere-store";
import { getAccount } from "@/lib/session";

type RouteContext = { params: Promise<{ id: string }> };

function handleError(label: string, err: unknown): Response {
  if (err instanceof EksAnywhereError) {
    return Response.json(
      { error: err.message, errors: err.errors, code: err.code },
      { status: err.status },
    );
  }
  console.error(`[${label}]`, err);
  return Response.json(
    { error: "Something went wrong. Try again.", code: "ServerException" },
    { status: 500 },
  );
}

export async function GET(_req: Request, ctx: RouteContext) {
  const account = await getAccount();
  if (!account) {
    return Response.json({ error: "Unauthorized", code: "AccessDeniedException" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const subscription = getSubscription(account.id, decodeURIComponent(id));
  if (!subscription) {
    return Response.json(
      { error: `No subscription found with id: ${id}.`, code: "ResourceNotFoundException" },
      { status: 404 },
    );
  }
  return Response.json({ subscription }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(req: Request, ctx: RouteContext) {
  const account = await getAccount();
  if (!account) {
    return Response.json({ error: "Unauthorized", code: "AccessDeniedException" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const raw = (await req.json().catch(() => null)) as UpdateEksAnywhereSubscriptionInput | null;
  const input = (raw && typeof raw === "object" ? raw : {}) as UpdateEksAnywhereSubscriptionInput;
  try {
    const subscription = updateSubscription(account.id, decodeURIComponent(id), input);
    return Response.json({ subscription });
  } catch (err) {
    return handleError("eks-anywhere-patch", err);
  }
}

export async function DELETE(_req: Request, ctx: RouteContext) {
  const account = await getAccount();
  if (!account) {
    return Response.json({ error: "Unauthorized", code: "AccessDeniedException" }, { status: 401 });
  }
  const { id } = await ctx.params;
  try {
    const subscription = cancelSubscription(account.id, decodeURIComponent(id));
    return Response.json({ subscription });
  } catch (err) {
    return handleError("eks-anywhere-cancel", err);
  }
}
