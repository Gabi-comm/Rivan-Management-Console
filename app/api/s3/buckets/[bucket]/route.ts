import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
type Context = { params: Promise<{ bucket: string }> };
/** Update an owned bucket's settings. */
export async function PATCH(req: Request, ctx: Context) {
  return consoleS3(req, "bucket", (await ctx.params).bucket);
}

/** Delete an empty owned bucket. */
export async function DELETE(req: Request, ctx: Context) {
  return consoleS3(req, "bucket", (await ctx.params).bucket);
}

export { PATCH as GET };
