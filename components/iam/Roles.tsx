"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Tabs } from "@/components/vpc/ui";
import { InfoLink } from "@/components/console/InfoLink";
import { pretty, serviceTrustPolicy } from "@/lib/iam-policy-doc";
import type { IamTag, ProviderView, RoleView } from "@/lib/iam-types";
import {
  Card, ConfirmDelete, DataTable, Flash, JsonBlock, Page, PageHeader, PolicyPicker, Steps, TagsEditor, ago, btn, btnPrimary, field, fieldError, fmtDate,
  mutate, policyHref, policyNameFromArn, useJson,
} from "./common";
import { PermissionsTab, TagsTab } from "./Entities";
import { fetchSummary } from "./PolicySummary";

// ---------- list ----------

export function RolesList({ created }: { created?: string }) {
  const { data, loading, reload } = useJson<{ roles: RoleView[] }>("/api/iam/roles");
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [flash, setFlash] = useState<string | null>(created ? `Role ${created} created.` : null);
  const roles = data?.roles ?? [];
  return (
    <Page crumbs={[{ label: "Roles" }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      <Card
        title={<>Roles <span className="font-normal text-muted">({roles.length})</span></>}
        topic="roles"
        description="An IAM role is an identity you can create that has specific permissions with credentials that are valid for short durations. Roles can be assumed by entities that you trust."
        actions={
          <>
            <button className={btn} disabled={!selected.length || selected.some((n) => roles.find((r) => r.name === n)?.serviceLinked)} onClick={() => setDeleting(selected)}>
              Delete
            </button>
            <Link href="/console/iam/roles/create" className={btnPrimary}>Create role</Link>
          </>
        }
      >
        <DataTable
          rows={roles}
          rowKey={(r) => r.name}
          select="multi"
          selected={selected}
          onSelect={setSelected}
          loading={loading}
          onRefresh={reload}
          search={(r, q) => r.name.toLowerCase().includes(q) || r.trustedEntities.toLowerCase().includes(q)}
          placeholder="Search"
          empty={<span>No roles. <Link href="/console/iam/roles/create" className="text-link">Create role</Link></span>}
          columns={[
            { header: "Role name", sort: (r) => r.name.toLowerCase(), cell: (r) => <Link href={`/console/iam/roles/${encodeURIComponent(r.name)}`} className="text-link hover:underline">{r.name}</Link> },
            { header: "Trusted entities", cell: (r) => r.trustedEntities },
            { header: "Last activity", sort: (r) => r.lastActivity?.at ?? 0, cell: (r) => (r.lastActivity ? ago(r.lastActivity.at) : "-") },
          ]}
        />
      </Card>
      {deleting && (
        <ConfirmDelete
          kind="role"
          name={deleting.length === 1 ? deleting[0] : "delete"}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            for (const n of deleting) {
              const e = await mutate(`/api/iam/roles/${encodeURIComponent(n)}`, "DELETE");
              if (e) return e;
            }
            setFlash(`Deleted ${deleting.join(", ")}.`);
            setSelected([]);
            reload();
            return null;
          }}
        >
          <p>
            Delete {deleting.join(", ")}? Instance profiles of the same name are deleted too, and active sessions stop working. Roles in use by running instances
            can&apos;t be deleted.
          </p>
        </ConfirmDelete>
      )}
    </Page>
  );
}

// ---------- create ----------

type EntityType = "service" | "account" | "web" | "saml" | "custom";

const USE_CASES = [
  { service: "ec2.amazonaws.com", label: "EC2", description: "Allows EC2 instances to call AWS services on your behalf." },
  { service: "lambda.amazonaws.com", label: "Lambda", description: "Allows Lambda functions to call AWS services on your behalf." },
  { service: "rds.amazonaws.com", label: "RDS", description: "Allows RDS to call AWS services on your behalf." },
  { service: "eks.amazonaws.com", label: "EKS - Cluster", description: "Allows the cluster Kubernetes control plane to manage AWS resources on your behalf." },
  { service: "s3.amazonaws.com", label: "S3", description: "Allows S3 to call AWS services on your behalf." },
  { service: "ecs-tasks.amazonaws.com", label: "Elastic Container Service Task", description: "Allows ECS tasks to call AWS services on your behalf." },
  { service: "cloudformation.amazonaws.com", label: "CloudFormation", description: "Allows CloudFormation to create and manage AWS stacks and resources on your behalf." },
];

const ENTITY_TYPES: { id: EntityType; title: string; text: string }[] = [
  { id: "service", title: "AWS service", text: "Allow AWS services like EC2, Lambda, or others to perform actions in this account." },
  { id: "account", title: "AWS account", text: "Allow entities in other AWS accounts belonging to you or a 3rd party to perform actions in this account." },
  { id: "web", title: "Web identity", text: "Allows users federated by the specified external web identity provider to assume this role to perform actions in this account." },
  { id: "saml", title: "SAML 2.0 federation", text: "Allow users federated with SAML 2.0 from a corporate directory to perform actions in this account." },
  { id: "custom", title: "Custom trust policy", text: "Create a custom trust policy to enable others to perform actions in this account." },
];

const CUSTOM_DEFAULT = pretty({ Version: "2012-10-17", Statement: [{ Sid: "Statement1", Effect: "Allow", Principal: {}, Action: "sts:AssumeRole" }] });

export function CreateRole({ accountId }: { accountId: string }) {
  const router = useRouter();
  const providers = useJson<{ providers: ProviderView[] }>("/api/iam/providers");
  const [step, setStep] = useState(0);
  const [type, setType] = useState<EntityType>("service");
  const [useCase, setUseCase] = useState(USE_CASES[0].service);
  const [otherAccount, setOtherAccount] = useState(false);
  const [acctId, setAcctId] = useState("");
  const [externalId, setExternalId] = useState<string | null>(null);
  const [requireMfa, setRequireMfa] = useState(false);
  const [provider, setProvider] = useState("");
  const [audience, setAudience] = useState("");
  const [custom, setCustom] = useState(CUSTOM_DEFAULT);
  const [trustErrors, setTrustErrors] = useState<string[]>([]);
  const [policies, setPolicies] = useState<string[]>([]);
  const [boundaryOn, setBoundaryOn] = useState(false);
  const [boundary, setBoundary] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState<string | null>(null);
  const [tags, setTags] = useState<IamTag[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const trust = useMemo(() => {
    switch (type) {
      case "service":
        return serviceTrustPolicy(useCase);
      case "account": {
        const cond: Record<string, Record<string, string | boolean>> = {};
        if (externalId) cond.StringEquals = { "sts:ExternalId": externalId };
        if (requireMfa) cond.Bool = { "aws:MultiFactorAuthPresent": true };
        return pretty({
          Version: "2012-10-17",
          Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Principal: { AWS: `arn:aws:iam::${otherAccount ? acctId : accountId}:root` }, ...(Object.keys(cond).length ? { Condition: cond } : {}) }],
        });
      }
      case "web": {
        const p = providers.data?.providers.find((x) => x.arn === provider);
        return pretty({
          Version: "2012-10-17",
          Statement: [{ Effect: "Allow", Principal: { Federated: provider || "" }, Action: "sts:AssumeRoleWithWebIdentity", Condition: { StringEquals: { [`${p?.name ?? "provider"}:aud`]: audience || p?.audiences[0] || "" } } }],
        });
      }
      case "saml":
        return pretty({
          Version: "2012-10-17",
          Statement: [{ Effect: "Allow", Principal: { Federated: provider || "" }, Action: "sts:AssumeRoleWithSAML", Condition: { StringEquals: { "SAML:aud": "https://signin.aws.amazon.com/saml" } } }],
        });
      default:
        return custom;
    }
  }, [type, useCase, otherAccount, acctId, accountId, externalId, requireMfa, provider, audience, providers.data, custom]);

  const desc = description ?? (type === "service" ? USE_CASES.find((u) => u.service === useCase)?.description ?? "" : "");
  const step1Error =
    type === "account" && otherAccount && !/^\d{12}$/.test(acctId) ? "Enter a 12-digit account ID." :
    (type === "web" || type === "saml") && !provider ? "Choose an identity provider." : null;
  const nameErr = name && !/^[\w+=,.@-]{1,64}$/.test(name) ? "Use up to 64 alphanumeric and '+=,.@-_' characters." : fields.name;

  const providerOptions = (providers.data?.providers ?? []).filter((p) => (type === "web" ? p.type === "OpenID Connect" : p.type === "SAML"));

  return (
    <Page crumbs={[{ label: "Roles", href: "/console/iam/roles" }, { label: "Create role" }]}>
      <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
        <Steps steps={["Select trusted entity", "Add permissions", "Name, review, and create"]} current={step} />
        <div className="min-w-0 space-y-4">
          {step === 0 && (
            <>
              <PageHeader title="Select trusted entity" topic="select-trusted-entity" />
              <Card title="Trusted entity type" topic="select-trusted-entity">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {ENTITY_TYPES.map((t) => (
                    <label key={t.id} className={`cursor-pointer rounded-xl border-2 p-3 text-sm ${type === t.id ? "border-link bg-[#f0f7ff]" : "border-[#c6c6cd]"}`}>
                      <span className="flex items-center gap-2 font-bold">
                        <input type="radio" name="entity" checked={type === t.id} onChange={() => (setType(t.id), setProvider(""))} /> {t.title}
                      </span>
                      <span className="mt-1 block text-[#414d5c]">{t.text}</span>
                    </label>
                  ))}
                </div>
              </Card>
              {type === "service" && (
                <Card title="Use case" description="Allow an AWS service like EC2, Lambda, or others to perform actions in this account.">
                  <label className="block max-w-md text-sm">
                    <span className="mb-1 block font-bold">Service or use case</span>
                    <select className={field} value={useCase} onChange={(e) => (setUseCase(e.target.value), setDescription(null))}>
                      {USE_CASES.map((u) => <option key={u.service} value={u.service}>{u.label}</option>)}
                    </select>
                  </label>
                  <p className="mt-3 text-sm">
                    <b>{USE_CASES.find((u) => u.service === useCase)?.label}</b>: {USE_CASES.find((u) => u.service === useCase)?.description}
                  </p>
                  {useCase === "ec2.amazonaws.com" && <p className="mt-1 text-xs text-[#414d5c]">An instance profile with the same name is created, so you can choose this role when launching instances.</p>}
                </Card>
              )}
              {type === "account" && (
                <Card title="An AWS account">
                  <fieldset className="space-y-2 text-sm">
                    <label className="flex items-center gap-2"><input type="radio" checked={!otherAccount} onChange={() => setOtherAccount(false)} /> This account ({accountId})</label>
                    <label className="flex items-center gap-2"><input type="radio" checked={otherAccount} onChange={() => setOtherAccount(true)} /> Another AWS account</label>
                  </fieldset>
                  {otherAccount && (
                    <label className="mt-2 block max-w-xs text-sm">
                      <span className="font-bold">Account ID</span>
                      <input className={`${field} mt-1 ${step1Error ? fieldError : ""}`} value={acctId} onChange={(e) => setAcctId(e.target.value.trim())} placeholder="123456789012" inputMode="numeric" />
                    </label>
                  )}
                  <div className="mt-4 space-y-2 text-sm">
                    <div className="font-bold">Options</div>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={externalId !== null} onChange={(e) => setExternalId(e.target.checked ? "" : null)} /> Require external ID (Best practice when a third party will assume this role)</label>
                    {externalId !== null && <input className={`${field} max-w-md`} value={externalId} onChange={(e) => setExternalId(e.target.value)} placeholder="External ID" aria-label="External ID" />}
                    <label className="flex items-center gap-2"><input type="checkbox" checked={requireMfa} onChange={(e) => setRequireMfa(e.target.checked)} /> Require MFA</label>
                  </div>
                </Card>
              )}
              {(type === "web" || type === "saml") && (
                <Card title={type === "web" ? "Web identity" : "SAML 2.0 based provider"}>
                  {providerOptions.length === 0 ? (
                    <p className="text-sm">
                      No {type === "web" ? "OpenID Connect" : "SAML"} providers yet. <Link className="text-link" href="/console/iam/identity-providers">Add an identity provider</Link> first.
                    </p>
                  ) : (
                    <div className="grid max-w-xl gap-3 text-sm">
                      <label><span className="mb-1 block font-bold">Identity provider</span>
                        <select className={field} value={provider} onChange={(e) => setProvider(e.target.value)}>
                          <option value="">Choose a provider</option>
                          {providerOptions.map((p) => <option key={p.arn} value={p.arn}>{p.name}</option>)}
                        </select>
                      </label>
                      {type === "web" && provider && (
                        <label><span className="mb-1 block font-bold">Audience</span>
                          <select className={field} value={audience} onChange={(e) => setAudience(e.target.value)}>
                            {providerOptions.find((p) => p.arn === provider)?.audiences.map((a) => <option key={a}>{a}</option>)}
                          </select>
                        </label>
                      )}
                    </div>
                  )}
                </Card>
              )}
              {type === "custom" && (
                <Card title="Custom trust policy" description="Create a custom trust policy to enable others to perform actions in this account.">
                  {trustErrors.length > 0 && <Flash tone="error" message={<ul className="list-disc pl-5">{trustErrors.map((e) => <li key={e}>{e}</li>)}</ul>} onClose={() => setTrustErrors([])} />}
                  <textarea aria-label="Trust policy JSON" spellCheck={false} className={`${field} min-h-[320px] font-mono text-[13px]`} value={custom} onChange={(e) => setCustom(e.target.value)} />
                </Card>
              )}
              {step1Error && <p className="text-sm text-[#db0000]">{step1Error}</p>}
              <div className="flex justify-end gap-2">
                <Link href="/console/iam/roles" className={btn}>Cancel</Link>
                <button
                  className={btnPrimary}
                  disabled={!!step1Error}
                  onClick={async () => {
                    const r = await fetchSummary(trust, "trust");
                    setTrustErrors(r.errors);
                    if (!r.errors.length) setStep(1);
                  }}
                >
                  Next
                </button>
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <PageHeader title="Add permissions" topic="add-permissions" />
              <Card title="Permissions policies" topic="add-permissions" description="Choose one or more policies to attach to your new role.">
                <PolicyPicker selected={policies} onChange={setPolicies} />
              </Card>
              <Card title={<>Set permissions boundary - <i className="font-normal">optional</i></>} topic="permissions-boundary">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={boundaryOn} onChange={(e) => setBoundaryOn(e.target.checked)} /> Use a permissions boundary to control the maximum role permissions
                </label>
                {boundaryOn && <div className="mt-3"><PolicyPicker selected={boundary} onChange={setBoundary} single /></div>}
              </Card>
              <div className="flex justify-end gap-2">
                <Link href="/console/iam/roles" className={btn}>Cancel</Link>
                <button className={btn} onClick={() => setStep(0)}>Previous</button>
                <button className={btnPrimary} onClick={() => setStep(2)}>Next</button>
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <PageHeader title="Name, review, and create" topic="review-and-create" />
              {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
              <Card title="Role details">
                <label className="block max-w-xl text-sm">
                  <span className="font-bold">Role name</span>
                  <span className="block text-[#414d5c]">Enter a meaningful name to identify this role.</span>
                  <input className={`${field} mt-1 ${nameErr ? fieldError : ""}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={64} placeholder="Enter role name" />
                  {nameErr ? <span className="text-xs text-[#db0000]">{nameErr}</span> : <span className="text-xs text-[#414d5c]">Maximum 64 characters. Use alphanumeric and &apos;+=,.@-_&apos; characters.</span>}
                </label>
                <label className="mt-4 block max-w-xl text-sm">
                  <span className="font-bold">Description</span>
                  <textarea className={`${field} mt-1`} rows={3} maxLength={1000} value={desc} onChange={(e) => setDescription(e.target.value)} />
                  <span className="text-xs text-[#414d5c]">Maximum 1000 characters.</span>
                </label>
              </Card>
              <Card title="Step 1: Select trusted entities" actions={<button className={btn} onClick={() => setStep(0)}>Edit</button>}>
                <div className="mb-1 text-sm font-bold">Trust policy</div>
                <JsonBlock value={trust} className="max-h-80" />
              </Card>
              <Card title="Step 2: Add permissions" actions={<button className={btn} onClick={() => setStep(1)}>Edit</button>}>
                <div className="text-sm">
                  <div className="font-bold">Permissions policy summary</div>
                  {policies.length ? (
                    <ul className="mt-1 list-disc pl-5">{policies.map((p) => <li key={p}><Link href={policyHref(p)} target="_blank" className="text-link">{policyNameFromArn(p)}</Link></li>)}</ul>
                  ) : (
                    <p className="text-[#414d5c]">No policies. The role can be assumed but has no permissions.</p>
                  )}
                  <div className="mt-3 font-bold">Permissions boundary</div>
                  <p>{boundaryOn && boundary[0] ? policyNameFromArn(boundary[0]) : "Not set"}</p>
                </div>
              </Card>
              <Card title={<>Step 3: Add tags - <i className="font-normal">optional</i></>} topic="add-tags">
                <TagsEditor tags={tags} onChange={setTags} />
              </Card>
              <div className="flex justify-end gap-2">
                <Link href="/console/iam/roles" className={btn}>Cancel</Link>
                <button className={btn} onClick={() => setStep(1)}>Previous</button>
                <button
                  className={btnPrimary}
                  disabled={busy || !name || !!nameErr}
                  onClick={async () => {
                    setBusy(true);
                    const res = await fetch("/api/iam/roles", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ name, description: desc, trustPolicy: trust, policies, boundary: boundaryOn ? boundary[0] : null, tags: tags.filter((t) => t.key) }),
                    });
                    const j = await res.json().catch(() => ({}));
                    setBusy(false);
                    if (!res.ok) {
                      setFields(j.fields ?? {});
                      return setErr(j.error ?? "Couldn't create the role.");
                    }
                    router.push(`/console/iam/roles?created=${encodeURIComponent(name)}`);
                  }}
                >
                  Create role
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </Page>
  );
}

// ---------- details ----------

export function RoleDetails({ name, accountId }: { name: string; accountId: string }) {
  const { data, error, reload } = useJson<{ role: RoleView }>(`/api/iam/roles/${encodeURIComponent(name)}`);
  const router = useRouter();
  const [tab, setTab] = useState("permissions");
  const [flash, setFlash] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editTrust, setEditTrust] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ description: string; max: number } | null>(null);
  const done = (m: string) => (setFlash(m), reload());
  if (error) return <Page crumbs={[{ label: "Roles", href: "/console/iam/roles" }, { label: name }]}><Flash tone="error" message={error} onClose={() => router.push("/console/iam/roles")} /></Page>;
  if (!data) return <Page crumbs={[{ label: "Roles", href: "/console/iam/roles" }, { label: name }]}><p className="text-sm">Loading…</p></Page>;
  const r = data.role;
  const url = `/api/iam/roles/${encodeURIComponent(r.name)}`;

  return (
    <Page crumbs={[{ label: "Roles", href: "/console/iam/roles" }, { label: r.name }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      {r.serviceLinked && (
        <Flash tone="info" onClose={() => {}} message={<>This is a service-linked role. Its trust policy and permissions are defined by the service ({r.trustedEntities}) and can&apos;t be changed.</>} />
      )}
      <PageHeader title={r.name} topic="roles" actions={!r.serviceLinked && <button className={btn} onClick={() => setDeleting(true)}>Delete</button>} />
      <Card
        title="Summary"
        className="mt-4"
        actions={!r.serviceLinked && <button className={btn} onClick={() => setEditing({ description: r.description, max: r.maxSessionDuration })}>Edit</button>}
      >
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="font-bold text-[#414d5c]">Creation date</dt><dd>{fmtDate(r.createdAt)}</dd></div>
          <div className="min-w-0"><dt className="font-bold text-[#414d5c]">ARN</dt><dd className="break-all">{r.arn}</dd></div>
          <div className="min-w-0"><dt className="font-bold text-[#414d5c]">Instance profile ARN</dt><dd className="break-all">{r.instanceProfileArn ?? "-"}</dd></div>
          <div><dt className="font-bold text-[#414d5c]">Last activity</dt><dd>{r.lastActivity ? `${ago(r.lastActivity.at)} (${r.lastActivity.region})` : "-"}</dd></div>
          <div><dt className="font-bold text-[#414d5c]">Maximum session duration</dt><dd>{r.maxSessionDuration / 3600} hour{r.maxSessionDuration === 3600 ? "" : "s"}</dd></div>
          <div><dt className="font-bold text-[#414d5c]">Description</dt><dd>{r.description || "-"}</dd></div>
        </dl>
      </Card>
      <div className="mt-6">
        <Tabs
          tabs={[
            { id: "permissions", label: "Permissions" },
            { id: "trust", label: "Trust relationships" },
            { id: "tags", label: "Tags" },
            { id: "sessions", label: "Revoke sessions" },
          ]}
          active={tab}
          onChange={setTab}
        />
      </div>
      <div className="mt-4">
        {tab === "permissions" && (
          <PermissionsTab kind="role" name={r.name} attached={r.attachedPolicies} inline={r.inlinePolicies} boundary={r.boundary} accountId={accountId} readOnly={r.serviceLinked} onChanged={done} />
        )}
        {tab === "trust" && (
          <Card
            title="Trusted entities"
            topic="select-trusted-entity"
            description="Entities that can assume this role under specified conditions."
            actions={!r.serviceLinked && editTrust === null && <button className={btn} onClick={() => setEditTrust(r.trustPolicy)}>Edit trust policy</button>}
          >
            {editTrust === null ? (
              <JsonBlock value={r.trustPolicy} className="max-h-[480px]" />
            ) : (
              <div className="space-y-3">
                <textarea aria-label="Trust policy JSON" spellCheck={false} className={`${field} min-h-[320px] font-mono text-[13px]`} value={editTrust} onChange={(e) => setEditTrust(e.target.value)} />
                <div className="flex justify-end gap-2">
                  <button className={btn} onClick={() => setEditTrust(null)}>Cancel</button>
                  <button className={btnPrimary} onClick={async () => { const e = await mutate(url, "PATCH", { op: "update", trustPolicy: editTrust }); if (e) setErr(e); else { setEditTrust(null); done("Trust policy updated."); } }}>Update policy</button>
                </div>
              </div>
            )}
          </Card>
        )}
        {tab === "tags" && <TagsTab kind="role" name={r.name} tags={r.tags} onSaved={done} />}
        {tab === "sessions" && (
          <Card title="Revoke active sessions" description="Credentials issued for this role before now stop working. New sessions still work.">
            <button className={btnPrimary} disabled={r.serviceLinked} onClick={async () => { const e = await mutate(url, "PATCH", { op: "revokeSessions" }); if (e) setErr(e); else done("Active sessions revoked."); }}>
              Revoke active sessions
            </button>
            <InfoLink content={{ title: "Revoke sessions", body: ["Adds an AWSRevokeOlderSessions deny that applies to sessions issued before this moment, and removes the stored session credentials."] }} />
          </Card>
        )}
      </div>
      {editing && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-[#0f141a]/40 p-4 pt-[10vh]">
          <div role="dialog" aria-modal="true" aria-label="Edit role" className="w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl">
            <h2 className="text-lg font-bold">Edit {r.name}</h2>
            <label className="mt-3 block text-sm"><span className="font-bold">Description</span>
              <textarea className={`${field} mt-1`} rows={3} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            </label>
            <label className="mt-3 block text-sm"><span className="font-bold">Maximum session duration</span>
              <select className={`${field} mt-1`} value={editing.max} onChange={(e) => setEditing({ ...editing, max: Number(e.target.value) })}>
                {[1, 2, 4, 8, 12].map((h) => <option key={h} value={h * 3600}>{h} hour{h === 1 ? "" : "s"}</option>)}
              </select>
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button className={btn} onClick={() => setEditing(null)}>Cancel</button>
              <button className={btnPrimary} onClick={async () => { const e = await mutate(url, "PATCH", { op: "update", description: editing.description, maxSessionDuration: editing.max }); if (e) setErr(e); else { setEditing(null); done("Role updated."); } }}>Save changes</button>
            </div>
          </div>
        </div>
      )}
      {deleting && (
        <ConfirmDelete kind="role" name={r.name} onClose={() => setDeleting(false)} onConfirm={async () => {
          const e = await mutate(url, "DELETE");
          if (!e) router.push("/console/iam/roles");
          return e;
        }} />
      )}
    </Page>
  );
}
