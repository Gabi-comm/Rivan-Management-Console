import { getAccount } from "@/lib/session";
import { createKeyPair, Ec2InputError, importKeyPair } from "@/lib/ec2-store";
import { rateLimit } from "@/lib/rate-limit";
import { parentRegion } from "@/lib/vpc-plan";
import { ec2Error, readBody } from "../response";

export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!rateLimit(`ec2:keys:${account.id}`, 20, 60_000)) return Response.json({ error: "Too many key pair requests. Try again in a minute." }, { status: 429 });
  const body = await readBody(req);
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    const region = parentRegion(account.region);
    if (body.mode === "create") return Response.json(createKeyPair(account, region, body.name as string, body.keyType as "rsa" | "ed25519"), { headers: { "Cache-Control": "no-store" } });
    if (body.mode === "import") return Response.json(importKeyPair(account, region, body.name as string, body.publicKey as string));
    throw new Ec2InputError({ mode: "Choose create or import." });
  } catch (err) { return ec2Error(err); }
}
