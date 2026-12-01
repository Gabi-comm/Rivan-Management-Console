/** Client-safe helpers for IAM policy JSON. */
import type { PolicyDocument, PolicyStatement } from "./iam-types";

export const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

export const statementsOf = (doc: PolicyDocument): PolicyStatement[] => arr(doc.Statement);

export const EMPTY_POLICY = `{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Sid": "Statement1",
            "Effect": "Allow",
            "Action": [],
            "Resource": []
        }
    ]
}`;

/** Pretty JSON with 4-space indentation, the way the IAM console shows it. */
export const pretty = (value: unknown) => JSON.stringify(value, null, 4);

/** Trust policy for an AWS service, e.g. ec2.amazonaws.com. */
export const serviceTrustPolicy = (service: string) =>
  pretty({
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: ["sts:AssumeRole"], Principal: { Service: [service] } }],
  });

/** "AWS Service: ec2", "Account: 123…", "Identity Provider: …" for the roles table. */
export function trustedEntitiesLabel(trust: string, serviceLinked = false): string {
  try {
    const doc = JSON.parse(trust) as PolicyDocument;
    const parts: string[] = [];
    for (const s of statementsOf(doc)) {
      if (s.Effect !== "Allow" || !s.Principal || s.Principal === "*") continue;
      for (const v of arr(s.Principal.Service))
        parts.push(`AWS Service: ${String(v).replace(/\.amazonaws\.com$/, "")}${serviceLinked ? " (Service-Linked Role)" : ""}`);
      for (const v of arr(s.Principal.AWS)) {
        const m = /(\d{12})/.exec(String(v));
        parts.push(m ? `Account: ${m[1]}` : String(v));
      }
      for (const v of arr(s.Principal.Federated)) parts.push(`Identity Provider: ${String(v).split("/").pop()}`);
    }
    return parts.length ? [...new Set(parts)].join(", ") : "-";
  } catch {
    return "-";
  }
}

/** IAM names: alphanumeric and +=,.@-_ */
export const IAM_NAME = /^[\w+=,.@-]+$/;
