import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
/** Download an owned object or selected version. */
export async function GET(req: Request, ctx: { params: Promise<{ bucket: string }> }) {
  return consoleS3(req, "object", (await ctx.params).bucket);
}
