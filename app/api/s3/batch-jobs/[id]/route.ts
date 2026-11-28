import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
async function handle(req: Request, ctx: Context) {
  return consoleS3(req, "batch-job", (await ctx.params).id);
}
export { handle as GET, handle as PATCH };
