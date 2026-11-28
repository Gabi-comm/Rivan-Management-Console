import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
async function handle(req: Request) {
  return consoleS3(req, "batch-jobs");
}
export { handle as GET, handle as POST };
