import type { RoutingRule, WebsiteConfig } from "./s3-types";
import { S3Error, validateKey } from "./s3-validation";
type AwsRule = {
  Condition?: { KeyPrefixEquals?: string; HttpErrorCodeReturnedEquals?: string };
  Redirect?: {
    HostName?: string;
    Protocol?: "http" | "https";
    ReplaceKeyPrefixWith?: string;
    ReplaceKeyWith?: string;
    HttpRedirectCode?: string;
  };
};
const validHost = (host: string) => typeof host === "string" && /^[A-Za-z0-9.-]+(?::[0-9]+)?$/.test(host);

/** Normalize AWS console routing-rule JSON into the shared internal contract. */
export function validateWebsite(input: WebsiteConfig | null): WebsiteConfig | null {
  if (input === null) return null;
  if (!input || typeof input !== "object") throw new S3Error("Invalid website configuration.");
  if (input.mode === "redirect") {
    if (!validHost(input.hostName) || ![null, "http", "https"].includes(input.protocol))
      throw new S3Error("Invalid website redirect host or protocol.");
    return input;
  }
  if (!input.indexDocument || input.indexDocument.includes("/"))
    throw new S3Error("Index document must be a file name.");
  validateKey(input.indexDocument);
  if (input.errorDocument !== null) validateKey(input.errorDocument);
  const rules = input.routingRules ?? [];
  if (!Array.isArray(rules) || rules.length > 50) throw new S3Error("Use at most 50 website routing rules.");
  const routingRules = rules.map((value) => {
    const raw = value as RoutingRule & AwsRule;
    const condition = raw.Condition
      ? {
          keyPrefixEquals: raw.Condition.KeyPrefixEquals,
          httpErrorCodeReturnedEquals: raw.Condition.HttpErrorCodeReturnedEquals,
        }
      : raw.condition;
    const redirect = raw.Redirect
      ? {
          hostName: raw.Redirect.HostName,
          protocol: raw.Redirect.Protocol,
          replaceKeyPrefixWith: raw.Redirect.ReplaceKeyPrefixWith,
          replaceKeyWith: raw.Redirect.ReplaceKeyWith,
          httpRedirectCode: raw.Redirect.HttpRedirectCode,
        }
      : raw.redirect;
    if (!redirect || !Object.values(redirect).some((v) => v !== undefined))
      throw new S3Error("Routing rules require a redirect.");
    if (redirect.hostName !== undefined && !validHost(redirect.hostName))
      throw new S3Error("Invalid routing redirect host.");
    if (redirect.protocol !== undefined && !["http", "https"].includes(redirect.protocol))
      throw new S3Error("Invalid routing redirect protocol.");
    if (redirect.httpRedirectCode !== undefined && !/^(301|302|303|307|308)$/.test(redirect.httpRedirectCode))
      throw new S3Error("Invalid HTTP redirect code.");
    if (redirect.replaceKeyWith !== undefined && redirect.replaceKeyPrefixWith !== undefined)
      throw new S3Error("Choose ReplaceKeyWith or ReplaceKeyPrefixWith.");
    for (const key of [condition?.keyPrefixEquals, redirect.replaceKeyWith, redirect.replaceKeyPrefixWith])
      if (key) validateKey(key);
    if (
      condition?.httpErrorCodeReturnedEquals !== undefined &&
      !/^4[0-9]{2}$/.test(condition.httpErrorCodeReturnedEquals)
    )
      throw new S3Error("Routing conditions require a 4xx error code.");
    return { condition: condition ?? null, redirect };
  });
  return { ...input, mode: "host", routingRules };
}
