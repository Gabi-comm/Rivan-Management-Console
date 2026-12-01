import { body, iamRoute } from "@/lib/iam-api";
import * as iam from "@/lib/iam-store";

export const runtime = "nodejs";

const arnOf = (req: Request) => new URL(req.url).searchParams.get("arn") ?? "";

/** One managed policy (?arn=…): details, versions and attached entities. */
export async function GET(req: Request) {
  return iamRoute((a) => {
    const policy = iam.getPolicy(a, arnOf(req));
    if (!policy) throw new iam.IamError("Policy not found.", 404, "NoSuchEntity");
    return { policy, versions: iam.listPolicyVersions(a, policy.arn), entities: iam.entitiesForPolicy(a, policy.arn) };
  });
}

export async function PATCH(req: Request) {
  return iamRoute(async (a) => {
    const arn = arnOf(req);
    const b = await body(req);
    switch (b.op) {
      case "createVersion":
        return iam.createPolicyVersion(a, arn, b.document, b.setDefault !== false);
      case "setDefault":
        return iam.setDefaultPolicyVersion(a, arn, String(b.versionId));
      case "deleteVersion":
        return iam.deletePolicyVersion(a, arn, String(b.versionId));
      case "meta":
        return iam.updatePolicyMeta(a, arn, b);
    }
    throw new iam.IamError(`Unknown operation ${String(b.op)}.`);
  });
}

export async function DELETE(req: Request) {
  return iamRoute((a) => iam.deletePolicy(a, arnOf(req)));
}
