/** Next.js server start hook: run the S3 REST endpoint in the same Node process. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build" || process.env.S3_REST_PORT === "0") return;
  const { startS3RestServer } = await import("./lib/s3-rest-server");
  startS3RestServer();
}
