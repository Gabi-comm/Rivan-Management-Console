import Link from "next/link";
import { headers } from "next/headers";
import { ExternalLink } from "lucide-react";
import { InfoLink } from "@/components/console/InfoLink";
import { AccountCard, Recommendation } from "@/components/iam/Pages";
import { listAccessKeys } from "@/lib/access-keys";
import { staleUserKeys } from "@/lib/iam-analyzer";
import { getSettings, iamCounts } from "@/lib/iam-store";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Dashboard" };

const card = "rounded-2xl border border-line bg-white p-5 shadow-sm";

export default async function IamDashboard() {
  const account = await requireAccount();
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host") ?? "localhost"}`;
  const counts = iamCounts(account);
  const settings = getSettings(account);
  const rootKeys = listAccessKeys(account.id).filter((k) => k.status === "Active");

  const stale = staleUserKeys(account);
  const resources = [
    { label: "User groups", n: counts.groups, href: "/console/iam/groups" },
    { label: "Users", n: counts.users, href: "/console/iam/users" },
    { label: "Roles", n: counts.roles, href: "/console/iam/roles" },
    { label: "Policies", n: counts.policies, href: "/console/iam/policies?type=Customer+managed" },
    { label: "Identity providers", n: counts.providers, href: "/console/iam/identity-providers" },
  ];

  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16 pt-4 sm:px-6">
      <h1 className="text-2xl font-bold">
        IAM Dashboard <InfoLink topic="iam-dashboard" />
      </h1>
      <div className="mt-4 grid gap-4 xl:grid-cols-[1fr_380px]">
        <div className="min-w-0 space-y-4">
          <section className={card}>
            <h2 className="text-lg font-bold">Security recommendations <span className="font-normal text-muted">({1 + (rootKeys.length ? 1 : 0) + (stale.length ? 1 : 0)})</span></h2>
            <ul className="mt-2">
              <Recommendation ok={false} title="Add MFA for root user">
                MFA for the Rivan root user isn&apos;t available in this lab; protect the root password and use IAM users or roles for daily work.
              </Recommendation>
              <Recommendation ok={!rootKeys.length} title={rootKeys.length ? `Root user has ${rootKeys.length} active access key${rootKeys.length === 1 ? "" : "s"}` : "Root user has no active access keys"}>
                {rootKeys.length ? (
                  <>Using access keys attached to an IAM user or role instead of the root user improves security. <Link className="text-link" href="/console/security-credentials">Manage access keys</Link></>
                ) : (
                  "Using access keys attached to an IAM user instead of the root user improves security."
                )}
              </Recommendation>
              {stale.length > 0 && (
                <Recommendation ok={false} title={`${stale.length} active access key${stale.length === 1 ? " is" : "s are"} older than 90 days`}>
                  Rotate long-term access keys regularly. <Link className="text-link" href="/console/iam/credential-report">Credential report</Link>
                </Recommendation>
              )}
              {settings.rootCredentialsManagement && <Recommendation ok title="Centralized root access is enabled" />}
            </ul>
          </section>
          <section className={card}>
            <h2 className="text-lg font-bold">
              IAM resources <InfoLink topic="iam-dashboard" />
            </h2>
            <p className="text-sm text-[#414d5c]">Resources in this AWS Account</p>
            <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-5">
              {resources.map((r) => (
                <div key={r.label} className="border-l-2 border-[#c6c6cd] pl-3">
                  <div className="text-sm text-[#414d5c]">{r.label}</div>
                  <Link href={r.href} className="text-3xl font-bold text-link hover:underline">{r.n}</Link>
                </div>
              ))}
            </div>
          </section>
          <section className={card}>
            <h2 className="text-lg font-bold">What&apos;s new</h2>
            <ul className="mt-2 space-y-2 text-sm">
              <li><b>IAM in Rivan Console.</b> Users, groups, roles and policies are enforced on S3, EKS, IAM and STS API calls.</li>
              <li><b>Visual policy editor.</b> Every action of {"465"} services, grouped by access level, with resources and request conditions.</li>
              <li><b>Temporary credentials.</b> <code>aws sts assume-role</code> issues session credentials that expire, and EC2 instance roles hand them to instances.</li>
            </ul>
          </section>
        </div>
        <div className="space-y-4">
          <AccountCard accountId={account.accountId} alias={settings.alias} origin={origin} />
          <section className={card}>
            <h2 className="text-lg font-bold">Quick Links</h2>
            <ul className="mt-2 space-y-1 text-sm">
              <li><Link className="text-link hover:underline" href="/console/security-credentials">My security credentials</Link></li>
              <li className="text-[#414d5c]">Manage your access keys and the credentials you use to sign in.</li>
            </ul>
          </section>
          <section className={card}>
            <h2 className="text-lg font-bold">Tools</h2>
            <ul className="mt-2 space-y-2 text-sm">
              <li><Link className="text-link hover:underline" href="/console/iam/policy-simulator">Policy simulator</Link><div className="text-[#414d5c]">Test and troubleshoot identity-based policies.</div></li>
              <li><Link className="text-link hover:underline" href="/console/iam/access-analyzer">Access Analyzer</Link><div className="text-[#414d5c]">Find resources shared outside the account and unused access.</div></li>
            </ul>
          </section>
          <section className={card}>
            <h2 className="text-lg font-bold">Additional information</h2>
            <ul className="mt-2 space-y-1 text-sm">
              {[
                ["Security best practices in IAM", "https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html"],
                ["IAM documentation", "https://docs.aws.amazon.com/iam/"],
                ["Policy evaluation logic", "https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html"],
              ].map(([l, href]) => (
                <li key={href}><a className="inline-flex items-center gap-1 text-link hover:underline" href={href} target="_blank" rel="noreferrer">{l} <ExternalLink size={13} /></a></li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
