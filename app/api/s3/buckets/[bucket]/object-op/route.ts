import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
/** Apply an owned object's requested operation. */
export async function POST(req: Request, ctx: { params: Promise<{ bucket: string }> }) {
  return consoleS3(req, "object-op", (await ctx.params).bucket);
}
