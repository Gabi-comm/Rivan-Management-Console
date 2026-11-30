import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
/** Create a signed URL for an owned object target. */
export async function POST(req: Request) {
  return consoleS3(req, "presign");
}
