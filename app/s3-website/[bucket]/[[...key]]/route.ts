import { publicS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
/** Serve a bucket website document under its public-access policy. */
export async function GET(req: Request, ctx: { params: Promise<{ bucket: string; key?: string[] }> }) {
  const p = await ctx.params;
  return publicS3(req, p.bucket, p.key ?? [], true);
}

export { GET as HEAD, GET as OPTIONS };
