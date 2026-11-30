import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
type Context = { params: Promise<{ bucket: string }> };
/** List owned objects and folders. */
export async function GET(req: Request, ctx: Context) {
  return consoleS3(req, "objects", (await ctx.params).bucket);
}

/** Stream an object upload to an owned bucket. */
export async function PUT(req: Request, ctx: Context) {
  return consoleS3(req, "objects", (await ctx.params).bucket);
}

/** Delete selected owned objects or versions. */
export async function DELETE(req: Request, ctx: Context) {
  return consoleS3(req, "objects", (await ctx.params).bucket);
}
