import "server-only";
import http from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { handleS3Rest, type RestRequest } from "./s3-rest";

/**
 * Plain node:http listener for the S3 REST protocol, started inside the Next server
 * process (instrumentation.ts). nginx :9000 proxies here. A raw HTTP server keeps the
 * exact request URI and headers for SigV4 and sends Content-Length on HEAD/GET, which
 * App Router route handlers strip.
 */

export function toRestRequest(req: http.IncomingMessage): RestRequest {
  const url = req.url ?? "/";
  const q = url.indexOf("?");
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers[name] = Array.isArray(value) ? value.join(",") : value;
  }
  const hasBody =
    !["GET", "HEAD"].includes(req.method ?? "GET") &&
    (headers["transfer-encoding"] !== undefined || Number(headers["content-length"] ?? 0) > 0);
  return {
    method: (req.method ?? "GET").toUpperCase(),
    rawPath: q < 0 ? url : url.slice(0, q),
    rawQuery: q < 0 ? "" : url.slice(q + 1),
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : null,
    ip: headers["x-real-ip"] || req.socket.remoteAddress || "-",
    protocol: headers["x-forwarded-proto"] === "https" ? "https" : "http",
  };
}

async function serve(req: http.IncomingMessage, res: http.ServerResponse) {
  const request = toRestRequest(req);
  const result = await handleS3Rest(request);
  const body = result.body;
  const headers: Record<string, string> = { ...result.headers };
  if (typeof body === "string" || Buffer.isBuffer(body)) {
    const bytes = typeof body === "string" ? Buffer.from(body) : body;
    if (headers["Content-Length"] === undefined) headers["Content-Length"] = String(bytes.length);
    res.writeHead(result.status, headers);
    res.end(request.method === "HEAD" ? undefined : bytes);
    return;
  }
  if (body && typeof (body as Readable).pipe === "function") {
    res.writeHead(result.status, headers);
    if (request.method === "HEAD") {
      (body as Readable).destroy();
      res.end();
      return;
    }
    await pipeline(body as Readable, res).catch(() => res.destroy());
    return;
  }
  if (headers["Content-Length"] === undefined && result.status !== 304 && result.status !== 204)
    headers["Content-Length"] = "0";
  res.writeHead(result.status, headers);
  res.end();
}

const globalForServer = globalThis as unknown as { rivanS3Rest?: http.Server };

export function startS3RestServer(
  port = Number(process.env.S3_REST_PORT || 9001),
  host = process.env.S3_REST_HOST || "0.0.0.0",
) {
  if (globalForServer.rivanS3Rest) return globalForServer.rivanS3Rest;
  const server = http.createServer((req, res) => {
    serve(req, res).catch((error) => {
      console.error("S3 REST server error", error);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/xml" });
      res.end();
    });
  });
  // Large uploads stream for minutes; keep the defaults from cutting them off.
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.on("error", (error) => console.error(`S3 REST endpoint could not listen on ${host}:${port}:`, error.message));
  server.listen(port, host, () => console.log(`S3 REST endpoint listening on ${host}:${port}`));
  globalForServer.rivanS3Rest = server;
  return server;
}
