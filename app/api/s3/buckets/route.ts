import { consoleS3 } from "@/lib/s3-http";
export const runtime = "nodejs";
/** Create a bucket for the signed-in account. */
export async function POST(req: Request) {
  return consoleS3(req, "create");
}

export { POST as GET };
