import { Ec2InputError } from "@/lib/ec2-store";

export function ec2Error(err: unknown): Response {
  if (err instanceof Ec2InputError) {
    const error = Object.values(err.errors)[0];
    const status = Object.entries(err.errors).some(([key, message]) => ["instance", "keyPair", "volume"].includes(key) && /not found\./i.test(message)) ? 404 : 400;
    return Response.json({ error, errors: err.errors }, { status });
  }
  console.error("[ec2]", err);
  return Response.json({ error: "Couldn't complete the EC2 request." }, { status: 500 });
}

export async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  const body: unknown = await req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
}
