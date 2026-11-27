import { getAccount } from "@/lib/session";
import { parentRegion, type VpcInput } from "@/lib/vpc-plan";
import { VpcInputError, createVpc } from "@/lib/vpc-store";

/** Create a VPC (VPC only, or VPC and more) in the account's current region. */
export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const input = (await req.json().catch(() => null)) as VpcInput | null;
  if (!input || typeof input !== "object") {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const result = createVpc(account, parentRegion(account.region), input);
    return Response.json(result);
  } catch (err) {
    if (err instanceof VpcInputError) {
      return Response.json({ error: "Fix the highlighted fields.", errors: err.errors }, { status: 400 });
    }
    console.error("[create-vpc]", err);
    return Response.json({ error: "Couldn't create the VPC." }, { status: 500 });
  }
}
