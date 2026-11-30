import "server-only";
import { EksError, agentToEks, type ViewContext } from "./eks-store";
import { getAccount } from "./session";
import { parentRegion } from "./vpc-plan";
import { VpcInputError } from "./vpc-store";

type Account = NonNullable<Awaited<ReturnType<typeof getAccount>>>;
export type EksRequestContext = { account: Account; region: string; view: ViewContext };

/** Host people use to reach public cluster endpoints: EKS_PUBLIC_HOST, RDS_PUBLIC_HOST, or the request host. */
export function publicHostOf(req: Request): string {
  const env = process.env.EKS_PUBLIC_HOST || process.env.RDS_PUBLIC_HOST;
  if (env) return env;
  const h = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost";
  return h.split(",")[0].trim().replace(/:\d+$/, "");
}

/** The signed-in account, its parent Region and the view context, or a 401 response. */
export async function eksContext(req: Request): Promise<EksRequestContext | Response> {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized", code: "AccessDeniedException" }, { status: 401 });
  return { account, region: parentRegion(account.region), view: { publicHost: publicHostOf(req) } };
}

export const isResponse = (v: unknown): v is Response => v instanceof Response;

export async function readBody<T>(req: Request): Promise<T> {
  const body = (await req.json().catch(() => null)) as T | null;
  return (body && typeof body === "object" ? body : {}) as T;
}

/** Run a handler; EksError and agent errors become { error, errors?, code } with the right status. */
export async function eksRespond(label: string, fn: () => Promise<unknown>): Promise<Response> {
  try {
    const result = await fn();
    return Response.json(result ?? { ok: true });
  } catch (raw) {
    const err = agentToEks(raw);
    if (err instanceof EksError) return Response.json({ error: err.message, errors: err.errors, code: err.code }, { status: err.status });
    if (err instanceof VpcInputError) return Response.json({ error: Object.values(err.errors)[0], errors: err.errors, code: "InvalidParameterException" }, { status: 400 });
    console.error(`[${label}]`, err);
    return Response.json({ error: "Something went wrong. Try again.", code: "ServerException" }, { status: 500 });
  }
}
