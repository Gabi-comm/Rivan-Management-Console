import { reviewEksToken, verifyWebhookCaller } from "@/lib/eks-token";
export const runtime = "nodejs";
export async function POST(req: Request) {
  let clusterId: string;
  try { clusterId = await verifyWebhookCaller(req); }
  catch { return Response.json({ error: "Unauthorized" }, { status: 401 }); }
  try {
    const text = await req.text();
    if (text.length > 20000) return Response.json({ error: "Request too large" }, { status: 413 });
    const body = JSON.parse(text);
    const version = body.apiVersion === "authentication.k8s.io/v1" ? "authentication.k8s.io/v1" : "authentication.k8s.io/v1beta1";
    return Response.json(reviewEksToken(clusterId, body.spec?.token, version), { headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ error: "Invalid request" }, { status: 400 }); }
}
