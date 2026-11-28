import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
type Context = { params: Promise<{ bucket: string }> };
async function handle(req: Request, ctx: Context) {
  return consoleS3(req, "request-metrics", (await ctx.params).bucket);
}
export { handle as GET };
