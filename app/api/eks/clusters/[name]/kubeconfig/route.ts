import { eksContext, eksRespond, isResponse } from "@/lib/eks-api";
import { getKubeconfig } from "@/lib/eks-store";

/** Download the cluster's kubeconfig as a YAML attachment. */
export async function GET(req: Request, route: RouteContext<"/api/eks/clusters/[name]/kubeconfig">) {
  const ctx = await eksContext(req);
  if (isResponse(ctx)) return ctx;
  const { name } = await route.params;
  let yaml = "";
  const failed = await eksRespond("eks-kubeconfig", async () => {
    yaml = await getKubeconfig(ctx.account, ctx.region, name, ctx.view);
    return null;
  });
  if (!yaml) return failed;
  return new Response(yaml, {
    headers: {
      "Content-Type": "application/yaml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name.replace(/[^A-Za-z0-9_.-]/g, "_")}-kubeconfig.yaml"`,
      "Cache-Control": "no-store",
    },
  });
}
