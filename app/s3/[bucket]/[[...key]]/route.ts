import { publicS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
type Context = { params: Promise<{ bucket: string; key?: string[] }> };
/** Serve policy-authorized or presigned S3 requests using Next's decoded parameters. */
async function handle(req: Request, ctx: Context) {
  const p = await ctx.params;
  return publicS3(req, p.bucket, p.key ?? []);
}
export { handle as GET, handle as HEAD, handle as PUT, handle as DELETE, handle as OPTIONS };
