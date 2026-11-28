import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
type Context = { params: Promise<{ name: string }> };
async function handle(req: Request, ctx: Context) {
  return consoleS3(req, "access-point", (await ctx.params).name);
}
export { handle as PATCH, handle as DELETE };
