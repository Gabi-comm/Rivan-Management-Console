"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Download, XCircle } from "lucide-react";
import { CopyButton, Modal, Toggle } from "@/components/vpc/ui";
import type { ResourceFinding, UnusedFinding } from "@/lib/iam-analyzer";
import type { IamAccountSettings, ProviderView, RoleView, SimulationResult, UserView } from "@/lib/iam-types";
import { REGIONS } from "@/lib/regions";
import { Card, ConfirmDelete, DataTable, Empty, Flash, Page, PageHeader, ago, btn, btnPrimary, field, fieldError, fmtDate, mutate, useJson } from "./common";
import { loadService } from "./PolicyEditor";

// ---------- dashboard alias ----------

export function AccountCard({ accountId, alias: initial, origin }: { accountId: string; alias: string | null; origin: string }) {
  const [alias, setAlias] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initial ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const signIn = `${origin}/signin?account=${alias ?? accountId}`;
  return (
    <Card title="AWS Account" topic="iam-dashboard">
      <dl className="space-y-3 text-sm">
        <div><dt className="font-bold text-[#414d5c]">Account ID</dt><dd className="flex items-center gap-1">{accountId}<CopyButton value={accountId} /></dd></div>
        <div>
          <dt className="font-bold text-[#414d5c]">Account Alias</dt>
          <dd className="flex flex-wrap items-center gap-2">
            {alias ?? "-"}
            <button className="text-link hover:underline" onClick={() => (setValue(alias ?? ""), setEditing(true))}>{alias ? "Edit" : "Create"}</button>
            {alias && <button className="text-link hover:underline" onClick={() => setConfirm(true)}>Delete</button>}
          </dd>
        </div>
        <div><dt className="font-bold text-[#414d5c]">Sign-in URL for IAM users in this account</dt><dd className="flex items-start gap-1 break-all">{signIn}<CopyButton value={signIn} /></dd></div>
      </dl>
      {editing && (
        <Modal
          title={alias ? "Edit account alias" : "Create alias for AWS account"}
          onClose={() => setEditing(false)}
          footer={
            <>
              <button className={btn} onClick={() => setEditing(false)}>Cancel</button>
              <button className={btnPrimary} onClick={async () => {
                const e = await mutate("/api/iam/settings", "PATCH", { alias: value });
                if (e) return setErr(e);
                setAlias(value);
                setEditing(false);
              }}>Save changes</button>
            </>
          }
        >
          <label className="block text-sm">
            <span className="font-bold">Preferred alias</span>
            <span className="block text-[#414d5c]">The alias replaces your account ID in the sign-in URL. It must be unique across all Rivan accounts.</span>
            <input className={`${field} mt-1 ${err ? fieldError : ""}`} value={value} onChange={(e) => (setValue(e.target.value.toLowerCase()), setErr(null))} maxLength={63} />
            {err ? <span className="text-xs text-[#db0000]">{err}</span> : <span className="text-xs text-[#414d5c]">3-63 lowercase letters, numbers and hyphens.</span>}
          </label>
        </Modal>
      )}
      {confirm && (
        <Modal title="Delete account alias?" onClose={() => setConfirm(false)} footer={<><button className={btn} onClick={() => setConfirm(false)}>Cancel</button><button className={btnPrimary} onClick={async () => { const e = await mutate("/api/iam/settings", "PATCH", { alias: null }); setConfirm(false); if (!e) setAlias(null); }}>Delete</button></>}>
          <p className="text-sm">The sign-in URL goes back to using your account ID. Anyone using the alias URL must use the new one.</p>
        </Modal>
      )}
    </Card>
  );
}

// ---------- identity providers ----------

export function IdentityProviders() {
  const { data, loading, reload } = useJson<{ providers: ProviderView[] }>("/api/iam/providers");
  const [selected, setSelected] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<"SAML" | "OpenID Connect">("OpenID Connect");
  const [form, setForm] = useState({ url: "", audience: "", name: "", metadata: "" });
  const [err, setErr] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const providers = data?.providers ?? [];
  const sel = providers.find((p) => p.name === selected[0]);
  return (
    <Page crumbs={[{ label: "Identity providers" }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      <Card
        title={<>Identity providers <span className="font-normal text-muted">({providers.length})</span></>}
        topic="identity-providers"
        description="Use an identity provider (IdP) to manage your user identities outside of AWS and give them permissions through roles."
        actions={<><button className={btn} disabled={!sel} onClick={() => setDeleting(true)}>Delete</button><button className={btnPrimary} onClick={() => (setAdding(true), setErr(null))}>Add provider</button></>}
      >
        <DataTable rows={providers} rowKey={(p) => p.name} select="single" selected={selected} onSelect={setSelected} loading={loading} onRefresh={reload} search={(p, q) => p.name.toLowerCase().includes(q)}
          empty={<Empty title="No identity providers">Add an OpenID Connect or SAML provider, then create a role that trusts it.</Empty>}
          columns={[
            { header: "Provider", cell: (p) => p.name },
            { header: "Type", cell: (p) => p.type },
            { header: "Audiences", cell: (p) => p.audiences.join(", ") || "-" },
            { header: "Creation time", cell: (p) => ago(p.createdAt) },
            { header: "ARN", cell: (p) => <span className="break-all font-mono text-xs">{p.arn}</span> },
          ]} />
      </Card>
      {adding && (
        <Modal wide title="Add an identity provider" onClose={() => setAdding(false)}
          footer={<><button className={btn} onClick={() => setAdding(false)}>Cancel</button><button className={btnPrimary} onClick={async () => {
            const res = await fetch("/api/iam/providers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(kind === "SAML" ? { kind, name: form.name, metadata: form.metadata } : { kind, url: form.url, audiences: form.audience.split(",") }) });
            const j = await res.json().catch(() => ({}));
            if (!res.ok) return setErr(j.error ?? "Couldn't add the provider.");
            setAdding(false);
            setFlash(`Provider ${j.name} added.`);
            reload();
          }}>Add provider</button></>}>
          {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
          <fieldset className="mb-4 grid gap-3 sm:grid-cols-2">
            {(["SAML", "OpenID Connect"] as const).map((k) => (
              <label key={k} className={`cursor-pointer rounded-xl border-2 p-3 text-sm ${kind === k ? "border-link bg-[#f0f7ff]" : "border-[#c6c6cd]"}`}>
                <span className="flex items-center gap-2 font-bold"><input type="radio" checked={kind === k} onChange={() => setKind(k)} /> {k}</span>
                <span className="mt-1 block text-[#414d5c]">{k === "SAML" ? "Establish trust between your AWS account and a SAML 2.0 compatible identity provider such as Shibboleth or Active Directory Federation Services." : "Establish trust between your AWS account and an identity provider such as Google, GitHub Actions or a Kubernetes service account issuer."}</span>
              </label>
            ))}
          </fieldset>
          {kind === "OpenID Connect" ? (
            <div className="space-y-3 text-sm">
              <label className="block"><span className="font-bold">Provider URL</span><input className={`${field} mt-1`} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://token.actions.githubusercontent.com" /></label>
              <label className="block"><span className="font-bold">Audience</span><input className={`${field} mt-1`} value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })} placeholder="sts.amazonaws.com" /><span className="text-xs text-[#414d5c]">The client ID issued by the provider. Separate several with commas.</span></label>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <label className="block"><span className="font-bold">Provider name</span><input className={`${field} mt-1`} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label className="block"><span className="font-bold">Metadata document</span>
                <input type="file" accept=".xml,text/xml" className="mt-1 block text-sm" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setForm({ ...form, metadata: await f.text() }); }} />
                <span className="text-xs text-[#414d5c]">{form.metadata ? `${form.metadata.length.toLocaleString()} characters loaded.` : "The SAML metadata XML from your identity provider."}</span>
              </label>
            </div>
          )}
        </Modal>
      )}
      {deleting && sel && <ConfirmDelete kind="identity provider" name={sel.name} onClose={() => setDeleting(false)} onConfirm={async () => { const e = await mutate(`/api/iam/providers?name=${encodeURIComponent(sel.name)}`, "DELETE"); if (!e) { setSelected([]); reload(); } return e; }}><p>Roles that trust {sel.name} can no longer be assumed through it.</p></ConfirmDelete>}
    </Page>
  );
}

// ---------- account settings ----------

type PasswordPolicy = NonNullable<IamAccountSettings["passwordPolicy"]>;
const DEFAULT_PP: PasswordPolicy = { minimumLength: 8, requireUppercase: true, requireLowercase: true, requireNumbers: true, requireSymbols: true, allowUsersToChange: true, maxAgeDays: 90, reusePrevention: 5 };

export function AccountSettings() {
  const { data, reload } = useJson<IamAccountSettings>("/api/iam/settings");
  const [editing, setEditing] = useState<PasswordPolicy | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!data) return <Page crumbs={[{ label: "Account settings" }]}><p className="text-sm">Loading…</p></Page>;
  const pp = data.passwordPolicy;
  const save = async (patch: Partial<IamAccountSettings>, msg: string) => {
    const e = await mutate("/api/iam/settings", "PATCH", patch);
    if (e) setErr(e);
    else {
      setFlash(msg);
      reload();
    }
  };
  return (
    <Page crumbs={[{ label: "Account settings" }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <PageHeader title="Account settings" topic="account-settings" />
      <div className="mt-4 space-y-4">
        <Card title="Password policy" topic="account-settings" description="Set the requirements for IAM user console passwords."
          actions={<>{pp && <button className={btn} onClick={() => save({ passwordPolicy: null }, "Password policy reset to the default.")}>Reset to default</button>}<button className={btnPrimary} onClick={() => setEditing(pp ?? DEFAULT_PP)}>Edit</button></>}>
          {pp ? (
            <ul className="space-y-1 text-sm">
              <li>Password minimum length: {pp.minimumLength} characters</li>
              {pp.requireUppercase && <li>Require at least one uppercase letter from the Latin alphabet (A-Z)</li>}
              {pp.requireLowercase && <li>Require at least one lowercase letter from the Latin alphabet (a-z)</li>}
              {pp.requireNumbers && <li>Require at least one number</li>}
              {pp.requireSymbols && <li>Require at least one non-alphanumeric character</li>}
              <li>Password expires in {pp.maxAgeDays ? `${pp.maxAgeDays} day(s)` : "never"}</li>
              <li>{pp.allowUsersToChange ? "Allow users to change their own password" : "Users can't change their own password"}</li>
              <li>{pp.reusePrevention ? `Remember last ${pp.reusePrevention} password(s) and prevent reuse` : "Password reuse allowed"}</li>
            </ul>
          ) : (
            <p className="text-sm">This AWS account uses the default password policy: minimum 8 characters, with at least three of uppercase, lowercase, numbers and symbols, and not your user name or email.</p>
          )}
        </Card>
        <Card title="Security Token Service (STS)" description="Session tokens from the global endpoint are valid in every region. Choose which regional endpoints issue credentials.">
          <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
            {REGIONS.map((r) => {
              const on = data.stsRegions[r.code] !== false;
              return (
                <div key={r.code} className="flex items-center justify-between gap-3 border-b border-[#ebebf0] py-1.5 text-sm">
                  <span>{r.group} ({r.name}) <span className="text-[#414d5c]">{r.code}</span></span>
                  <Toggle checked={on} label={on ? "Active" : "Inactive"} onChange={(v) => save({ stsRegions: { ...data.stsRegions, [r.code]: v } }, `STS ${v ? "activated" : "deactivated"} in ${r.code}.`)} />
                </div>
              );
            })}
          </div>
        </Card>
      </div>
      {editing && (
        <Modal title="Edit password policy" onClose={() => setEditing(null)} footer={<><button className={btn} onClick={() => setEditing(null)}>Cancel</button><button className={btnPrimary} onClick={async () => { await save({ passwordPolicy: editing }, "Password policy updated."); setEditing(null); }}>Save changes</button></>}>
          <div className="space-y-3 text-sm">
            <label className="block"><span className="font-bold">Password minimum length</span><input type="number" min={6} max={128} className={`${field} mt-1 w-32`} value={editing.minimumLength} onChange={(e) => setEditing({ ...editing, minimumLength: Number(e.target.value) })} /></label>
            {([["requireUppercase", "Require at least one uppercase letter"], ["requireLowercase", "Require at least one lowercase letter"], ["requireNumbers", "Require at least one number"], ["requireSymbols", "Require at least one non-alphanumeric character"], ["allowUsersToChange", "Allow users to change their own password"]] as const).map(([k, l]) => (
              <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={editing[k]} onChange={(e) => setEditing({ ...editing, [k]: e.target.checked })} /> {l}</label>
            ))}
            <label className="block"><span className="font-bold">Password expiration (days, blank = never)</span><input type="number" min={1} max={1095} className={`${field} mt-1 w-32`} value={editing.maxAgeDays ?? ""} onChange={(e) => setEditing({ ...editing, maxAgeDays: e.target.value ? Number(e.target.value) : null })} /></label>
            <label className="block"><span className="font-bold">Prevent password reuse (remember last N)</span><input type="number" min={1} max={24} className={`${field} mt-1 w-32`} value={editing.reusePrevention ?? ""} onChange={(e) => setEditing({ ...editing, reusePrevention: e.target.value ? Number(e.target.value) : null })} /></label>
          </div>
        </Modal>
      )}
    </Page>
  );
}

// ---------- root access management ----------

export function RootAccessManagement() {
  const { data, reload } = useJson<IamAccountSettings>("/api/iam/settings");
  const [err, setErr] = useState<string | null>(null);
  const on = !!data?.rootCredentialsManagement;
  return (
    <Page crumbs={[{ label: "Root access management" }]}>
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <PageHeader title="Root access management" topic="security-credentials" description="Centrally manage root user credentials. When enabled, root access keys can't be created from the console, and existing root keys are flagged on the dashboard." />
      <Card title="Centralized root access" className="mt-4" actions={<button className={on ? btn : btnPrimary} onClick={async () => { const e = await mutate("/api/iam/settings", "PATCH", { rootCredentialsManagement: !on }); if (e) setErr(e); else reload(); }}>{on ? "Disable" : "Enable"}</button>}>
        <p className="text-sm">Root credentials management: <b>{on ? "Enabled" : "Disabled"}</b></p>
        <p className="mt-2 text-sm text-[#414d5c]">Best practice is to avoid root access keys entirely. Create IAM users or roles with only the permissions they need. <Link className="text-link" href="/console/security-credentials">Review root access keys</Link></p>
      </Card>
    </Page>
  );
}

// ---------- informational pages ----------

export function InfoPage({ title, crumbs, topic, description, empty, emptyText, children }: { title: string; crumbs: { label: string; href?: string }[]; topic?: string; description: string; empty: string; emptyText: string; children?: ReactNode }) {
  return (
    <Page crumbs={crumbs}>
      <PageHeader title={title} topic={topic} description={description} />
      <Card className="mt-4"><Empty title={empty}>{emptyText}</Empty>{children}</Card>
    </Page>
  );
}

// ---------- access analyzer ----------

type AnalyzerData = { analyzer: IamAccountSettings["analyzer"]; resource: ResourceFinding[]; unused: { days: number; findings: UnusedFinding[] } | null };

export function AnalyzerResource() {
  const { data, loading, reload } = useJson<AnalyzerData>("/api/iam/analyzer");
  const [filter, setFilter] = useState<"Active" | "Archived" | "All">("Active");
  const rows = (data?.resource ?? []).filter((f) => filter === "All" || f.status === filter);
  return (
    <Page crumbs={[{ label: "Access Analyzer", href: "/console/iam/access-analyzer" }, { label: "Resource analysis" }]}>
      <PageHeader title="Resource analysis" topic="access-analyzer" description="Findings for resources in this account that are shared with an external entity: public S3 buckets, buckets shared with other accounts, and roles that other accounts or anyone can assume." />
      <Card className="mt-4" title={<>Findings <span className="font-normal text-muted">({rows.length})</span></>}>
        <DataTable rows={rows} rowKey={(f) => f.id} loading={loading} onRefresh={reload} search={(f, q) => f.resource.toLowerCase().includes(q)} placeholder="Filter findings"
          toolbar={<select className={`${field} w-auto`} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Status"><option>Active</option><option>Archived</option><option>All</option></select>}
          empty={<Empty title="No active findings">No resources in this account are shared outside it.</Empty>}
          columns={[
            { header: "Resource", cell: (f) => <span className="break-all">{f.resource}</span> },
            { header: "Resource type", cell: (f) => f.resourceType },
            { header: "Access", cell: (f) => <span className={f.access === "Public" ? "font-bold text-[#db0000]" : ""}>{f.access}</span> },
            { header: "External principal", cell: (f) => f.externalPrincipals.join(", ") },
            { header: "Condition", cell: (f) => f.condition },
            { header: "Shared through", cell: (f) => f.sharedThrough },
            { header: "Updated", cell: (f) => ago(f.updatedAt) },
          ]} />
      </Card>
    </Page>
  );
}

export function AnalyzerUnused() {
  const { data, loading, reload } = useJson<AnalyzerData>("/api/iam/analyzer");
  return (
    <Page crumbs={[{ label: "Access Analyzer", href: "/console/iam/access-analyzer" }, { label: "Unused access" }]}>
      <PageHeader title="Unused access" topic="access-analyzer" description="Roles, access keys and passwords that haven't been used within the analyzer's tracking period. Remove what isn't needed." />
      {data && !data.unused ? (
        <Card className="mt-4"><Empty title="No unused access analyzer">Create an analyzer to start tracking unused access. <Link className="text-link" href="/console/iam/access-analyzer/settings">Analyzer settings</Link></Empty></Card>
      ) : (
        <Card className="mt-4" title={<>Findings <span className="font-normal text-muted">({data?.unused?.findings.length ?? 0})</span></>} description={data?.unused ? `Tracking period: ${data.unused.days} days.` : undefined}>
          <DataTable rows={data?.unused?.findings ?? []} rowKey={(f) => f.id} loading={loading} onRefresh={reload} search={(f, q) => f.resource.toLowerCase().includes(q) || f.type.toLowerCase().includes(q)}
            empty={<Empty title="No unused access">Everything was used within the tracking period.</Empty>}
            columns={[
              { header: "Finding type", cell: (f) => f.type },
              { header: "Resource", cell: (f) => <span className="break-all">{f.resource}</span> },
              { header: "Resource type", cell: (f) => f.resourceType },
              { header: "Last used", cell: (f) => (f.lastUsed ? fmtDate(f.lastUsed) : "Never") },
              { header: "Details", cell: (f) => f.detail },
            ]} />
        </Card>
      )}
    </Page>
  );
}

export function AnalyzerSettings() {
  const { data, reload } = useJson<AnalyzerData>("/api/iam/analyzer");
  const [form, setForm] = useState<{ name: string; days: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const a = data?.analyzer;
  return (
    <Page crumbs={[{ label: "Access Analyzer", href: "/console/iam/access-analyzer" }, { label: "Analyzer settings" }]}>
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <PageHeader title="Analyzer settings" topic="access-analyzer" />
      <Card className="mt-4" title="Analyzers" description="The external access analyzer for this account runs automatically. Create an unused access analyzer to find roles, keys and passwords nobody uses."
        actions={<>{a && <button className={btn} onClick={() => setDeleting(true)}>Delete</button>}<button className={btnPrimary} onClick={() => setForm({ name: a?.name ?? "UnusedAccess-ConsoleAnalyzer", days: a?.unusedAccessDays ?? 90 })}>{a ? "Edit" : "Create analyzer"}</button></>}>
        <DataTable rows={[{ name: "ConsoleAnalyzer", type: "External access", status: "Active", createdAt: null as number | null, days: "-" }, ...(a ? [{ name: a.name, type: "Unused access", status: "Active", createdAt: a.createdAt, days: `${a.unusedAccessDays} days` }] : [])]}
          rowKey={(r) => r.name} columns={[{ header: "Name", cell: (r) => r.name }, { header: "Type", cell: (r) => r.type }, { header: "Tracking period", cell: (r) => r.days }, { header: "Status", cell: (r) => <span className="inline-flex items-center gap-1 text-[#00802f]"><CheckCircle2 size={14} /> {r.status}</span> }, { header: "Created", cell: (r) => (r.createdAt ? fmtDate(r.createdAt) : "-") }]} />
      </Card>
      {form && (
        <Modal title={a ? "Edit analyzer" : "Create analyzer"} onClose={() => setForm(null)} footer={<><button className={btn} onClick={() => setForm(null)}>Cancel</button><button className={btnPrimary} onClick={async () => { const e = await mutate("/api/iam/analyzer", "PUT", { name: form.name, unusedAccessDays: form.days }); if (e) setErr(e); else { setForm(null); reload(); } }}>{a ? "Save changes" : "Create analyzer"}</button></>}>
          <div className="space-y-3 text-sm">
            <label className="block"><span className="font-bold">Name</span><input className={`${field} mt-1`} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="block"><span className="font-bold">Tracking period (days)</span><input type="number" min={1} max={365} className={`${field} mt-1 w-32`} value={form.days} onChange={(e) => setForm({ ...form, days: Number(e.target.value) })} /><span className="block text-xs text-[#414d5c]">Access not used within this many days is reported.</span></label>
          </div>
        </Modal>
      )}
      {deleting && a && <ConfirmDelete kind="analyzer" name={a.name} onClose={() => setDeleting(false)} onConfirm={async () => { const e = await mutate("/api/iam/analyzer", "PUT", { delete: true }); if (!e) reload(); return e; }} />}
    </Page>
  );
}

export function AnalyzerOverview() {
  const { data } = useJson<AnalyzerData>("/api/iam/analyzer");
  const active = data?.resource.filter((f) => f.status === "Active").length ?? 0;
  return (
    <Page crumbs={[{ label: "Access Analyzer" }]}>
      <PageHeader title="Access Analyzer" topic="access-analyzer" description="Identify resources shared with external entities and access that nobody uses." />
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Card title="Resource analysis"><p className="text-3xl font-bold">{active}</p><p className="text-sm text-[#414d5c]">active external access findings</p><Link className="mt-2 inline-block text-sm text-link" href="/console/iam/access-analyzer/resource-analysis">View findings</Link></Card>
        <Card title="Unused access"><p className="text-3xl font-bold">{data?.unused ? data.unused.findings.length : "-"}</p><p className="text-sm text-[#414d5c]">{data?.unused ? "unused access findings" : "No unused access analyzer"}</p><Link className="mt-2 inline-block text-sm text-link" href={data?.unused ? "/console/iam/access-analyzer/unused-access" : "/console/iam/access-analyzer/settings"}>{data?.unused ? "View findings" : "Create analyzer"}</Link></Card>
      </div>
    </Page>
  );
}

// ---------- policy simulator ----------

export function PolicySimulator() {
  const users = useJson<{ users: UserView[] }>("/api/iam/users");
  const roles = useJson<{ roles: RoleView[] }>("/api/iam/roles");
  const [principal, setPrincipal] = useState("");
  const [service, setService] = useState("s3");
  const [actions, setActions] = useState<string[]>([]);
  const [available, setAvailable] = useState<string[] | null>(null);
  const [resource, setResource] = useState("*");
  const [sourceIp, setSourceIp] = useState("");
  const [mfa, setMfa] = useState(false);
  const [results, setResults] = useState<SimulationResult[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const pickService = async (p: string) => {
    setService(p);
    setActions([]);
    setAvailable(null);
    try {
      const s = await loadService(p);
      setAvailable(s.actions.map((a) => a.n));
    } catch {
      setAvailable([]);
    }
  };
  useEffect(() => {
    let live = true;
    loadService("s3").then((s) => live && setAvailable((cur) => cur ?? s.actions.map((a) => a.n)));
    return () => {
      live = false;
    };
  }, []);
  const [type, name] = principal.split(/:(.*)/);
  return (
    <Page crumbs={[{ label: "Policy simulator" }]}>
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <PageHeader title="Policy simulator" topic="policy-simulator" description="Test the policies attached to a user or role: choose actions and a resource, then run the same evaluation Rivan uses for S3, EKS, IAM and STS requests." />
      <div className="mt-4 grid gap-4 xl:grid-cols-[360px_1fr]">
        <Card title="Principal">
          <select className={field} value={principal} onChange={(e) => setPrincipal(e.target.value)} aria-label="Principal">
            <option value="">Choose a user or role</option>
            <optgroup label="Users">{users.data?.users.map((u) => <option key={u.name} value={`user:${u.name}`}>{u.name}</option>)}</optgroup>
            <optgroup label="Roles">{roles.data?.roles.map((r) => <option key={r.name} value={`role:${r.name}`}>{r.name}</option>)}</optgroup>
          </select>
          <p className="mt-2 text-xs text-[#414d5c]">Users include policies from their groups. Permissions boundaries apply.</p>
        </Card>
        <Card title="Action settings and results">
          <div className="grid gap-3 text-sm md:grid-cols-2">
            <label><span className="font-bold">Service prefix</span><input className={`${field} mt-1`} value={service} onChange={(e) => setService(e.target.value.toLowerCase())} onBlur={(e) => pickService(e.target.value.toLowerCase())} placeholder="s3" /></label>
            <label><span className="font-bold">Resource ARN</span><input className={`${field} mt-1 font-mono`} value={resource} onChange={(e) => setResource(e.target.value)} placeholder="arn:aws:s3:::my-bucket/*" /></label>
            <label><span className="font-bold">aws:SourceIp - <i className="font-normal">optional</i></span><input className={`${field} mt-1`} value={sourceIp} onChange={(e) => setSourceIp(e.target.value)} placeholder="203.0.113.10" /></label>
            <label className="flex items-center gap-2 self-end pb-2"><input type="checkbox" checked={mfa} onChange={(e) => setMfa(e.target.checked)} /> aws:MultiFactorAuthPresent = true</label>
          </div>
          <div className="mt-3">
            <input className={field} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter actions" aria-label="Filter actions" />
            <div className="mt-2 grid max-h-56 gap-x-4 overflow-y-auto rounded-lg border border-line p-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {(available ?? []).filter((a) => a.toLowerCase().includes(q.toLowerCase())).map((a) => (
                <label key={a} className="flex items-center gap-2 truncate"><input type="checkbox" checked={actions.includes(a)} onChange={() => setActions(actions.includes(a) ? actions.filter((x) => x !== a) : [...actions, a])} /> {a}</label>
              ))}
              {available && !available.length && <p className="text-[#db0000]">Unknown service prefix.</p>}
            </div>
            <p className="mt-1 text-xs text-[#414d5c]">{actions.length} selected</p>
          </div>
          <div className="mt-3 flex gap-2">
            <button className={btnPrimary} disabled={!principal || !actions.length} onClick={async () => {
              const res = await fetch("/api/iam/simulate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ principalType: type, principalName: name, actions: actions.map((a) => `${service}:${a}`), resource, sourceIp, mfa }) });
              const j = await res.json().catch(() => ({}));
              if (!res.ok) return setErr(j.error ?? "Simulation failed.");
              setResults(j.results);
            }}>Run simulation</button>
            <button className={btn} onClick={() => setResults(null)}>Clear results</button>
          </div>
          {results && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm">
                <thead><tr className="border-b border-[#c6c6cd] text-[#414d5c]"><th className="py-2 pr-4">Action</th><th className="py-2 pr-4">Resource</th><th className="py-2 pr-4">Permission</th><th className="py-2 pr-4">Matched statements</th></tr></thead>
                <tbody>
                  {results.map((r) => (
                    <tr key={r.action} className="border-b border-[#ebebf0] align-top">
                      <td className="py-2 pr-4 font-mono text-xs">{r.action}</td>
                      <td className="break-all py-2 pr-4 font-mono text-xs">{r.resource}</td>
                      <td className="py-2 pr-4">
                        {r.decision === "allowed" ? <span className="inline-flex items-center gap-1 font-bold text-[#00802f]"><CheckCircle2 size={14} /> allowed</span>
                          : <span className="inline-flex items-center gap-1 font-bold text-[#db0000]"><XCircle size={14} /> denied{r.decision === "explicitDeny" ? " (explicit)" : " (implicit)"}</span>}
                      </td>
                      <td className="py-2 pr-4 text-xs">{r.matchedStatements.map((m, i) => <div key={i}>{m.effect}: {m.source}{m.sid ? ` / ${m.sid}` : ""}</div>)}{!r.matchedStatements.length && "None"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </Page>
  );
}

// ---------- credential report ----------

export function CredentialReport() {
  const [generatedAt, setGeneratedAt] = useState<number | null>(null);
  return (
    <Page crumbs={[{ label: "Credential report" }]}>
      <PageHeader title="Credential report" topic="credential-report" description="Download a report that lists all of your account's users and the status of their credentials: passwords, access keys and when they were last used." />
      <Card className="mt-4" title="Generate report">
        <p className="text-sm text-[#414d5c]">The report is a CSV file in the same column order as IAM&apos;s GetCredentialReport.</p>
        <a className={`${btnPrimary} mt-3`} href="/api/iam/credential-report" onClick={() => setGeneratedAt(Date.now())}>
          <Download size={15} /> Download credential report
        </a>
        {generatedAt && <p className="mt-2 text-sm">Last generated: {fmtDate(generatedAt)}</p>}
      </Card>
    </Page>
  );
}

// ---------- dashboard recommendations ----------

export function Recommendation({ ok, title, children }: { ok: boolean; title: string; children?: ReactNode }) {
  return (
    <li className="flex items-start gap-2 border-b border-[#ebebf0] py-2 text-sm">
      {ok ? <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-[#00802f]" /> : <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[#8d6605]" />}
      <div><div className="font-bold">{title}</div>{children && <div className="text-[#414d5c]">{children}</div>}</div>
    </li>
  );
}
