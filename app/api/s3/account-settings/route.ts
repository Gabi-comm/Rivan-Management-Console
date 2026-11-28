import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
async function handle(req: Request) {
  return consoleS3(req, "account-settings");
}
export { handle as GET, handle as PUT };
