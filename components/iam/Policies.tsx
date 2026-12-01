"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Modal, Tabs } from "@/components/vpc/ui";
import { EMPTY_POLICY } from "@/lib/iam-policy-doc";
import type { IamTag, ManagedPolicyView, PolicyVersionView } from "@/lib/iam-types";
import {
  Card, ConfirmDelete, DataTable, Flash, JsonBlock, Page, PageHeader, POLICY_TYPES, Steps, TagsEditor, btn, btnPrimary, fmtDate, field, fieldError,
  mutate, policyHref, usePolicies, useJson,
} from "./common";
import { PolicyEditor } from "./PolicyEditor";
import { fetchSummary, PolicySummary, type Summary } from "./PolicySummary";

// ---------- list ----------

export function PoliciesList({ created }: { created?: string }) {
  const { data, loading, reload } = usePolicies();
  const router = useRouter();
  const [type, setType] = useState<(typeof POLICY_TYPES)[number]>("All types");
  const [usage, setUsage] = useState("All");
  const [selected, setSelected] = useState<string[]>([]);
  const [menu, setMenu] = useState(false);
  const [deleting, setDeleting] = useState<ManagedPolicyView | null>(null);
  const [flash, setFlash] = useState<string | null>(created ? `Policy ${created} created.` : null);
  const [attaching, setAttaching] = useState<ManagedPolicyView | null>(null);
  const policies = (data?.policies ?? []).filter(
    (p) => (type === "All types" || p.type === type) && (usage === "All" || (usage === "Unused" ? p.usedAs === "None" : p.usedAs.includes(usage))),
  );
  const sel = (data?.policies ?? []).find((p) => p.arn === selected[0]) ?? null;

  return (
    <Page crumbs={[{ label: "Policies" }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      <Card
        title={<>Policies <span className="font-normal text-muted">({data?.policies.length ?? 0})</span></>}
        topic="policies"
        description="A policy is an object in AWS that defines permissions."
        actions={
          <>
            <div className="relative">
              <button className={btn} disabled={!sel} aria-expanded={menu} onClick={() => setMenu(!menu)}>
                Actions <ChevronDown size={15} />
              </button>
              {menu && sel && (
                <ul className="absolute right-0 z-20 mt-1 w-48 rounded-lg border border-line bg-white py-1 text-sm shadow-lg">
                  <li><button className="w-full px-3 py-1.5 text-left hover:bg-[#f0f7ff]" onClick={() => (setAttaching(sel), setMenu(false))}>Attach</button></li>
                  <li><button className="w-full px-3 py-1.5 text-left hover:bg-[#f0f7ff]" onClick={() => router.push(policyHref(sel.arn) + "&tab=entities")}>Detach</button></li>
                  <li>
                    <button className="w-full px-3 py-1.5 text-left hover:bg-[#f0f7ff] disabled:text-[#8c8c94]" disabled={sel.type !== "Customer managed"} onClick={() => (setDeleting(sel), setMenu(false))}>
                      Delete
                    </button>
                  </li>
                </ul>
              )}
            </div>
            <button className={btn} disabled={!sel || sel.type !== "Customer managed"} onClick={() => sel && setDeleting(sel)}>Delete</button>
            <Link href="/console/iam/policies/create" className={btnPrimary}>Create policy</Link>
          </>
        }
      >
        <DataTable
          rows={policies}
          rowKey={(p) => p.arn}
          select="single"
          selected={selected}
          onSelect={setSelected}
          loading={loading}
          onRefresh={reload}
          search={(p, q) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q)}
          placeholder="Filter by Type, Policy name and Description"
          toolbar={
            <>
              <select className={`${field} w-auto`} value={type} onChange={(e) => setType(e.target.value as (typeof POLICY_TYPES)[number])} aria-label="Filter by type">
                {POLICY_TYPES.map((t) => <option key={t}>{t}</option>)}
              </select>
              <select className={`${field} w-auto`} value={usage} onChange={(e) => setUsage(e.target.value)} aria-label="Filter by usage">
                <option>All</option>
                <option value="Permissions policy">Permissions policy</option>
                <option value="Permissions boundary">Permissions boundary</option>
                <option>Unused</option>
              </select>
            </>
          }
          columns={[
            { header: "Policy name", sort: (p) => p.name.toLowerCase(), cell: (p) => <Link href={policyHref(p.arn)} className="text-link hover:underline">{p.name}</Link> },
            { header: "Type", sort: (p) => p.type, cell: (p) => p.type },
            { header: "Used as", sort: (p) => p.usedAs, cell: (p) => p.usedAs },
            { header: "Description", cell: (p) => <span className="line-clamp-2 max-w-xl">{p.description || "-"}</span> },
          ]}
        />
      </Card>
      {deleting && (
        <ConfirmDelete
          kind="policy"
          name={deleting.name}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            const e = await mutate(`/api/iam/policies/item?arn=${encodeURIComponent(deleting.arn)}`, "DELETE");
            if (!e) {
              setFlash(`Policy ${deleting.name} deleted.`);
              setSelected([]);
              reload();
            }
            return e;
          }}
        >
          <p>Deleting {deleting.name} detaches it from all {deleting.attachmentCount} entities first. This can&apos;t be undone.</p>
        </ConfirmDelete>
      )}
      {attaching && <AttachPolicy policy={attaching} onClose={() => setAttaching(null)} onDone={(m) => (setFlash(m), reload())} />}
    </Page>
  );
}

/** Attach a policy to users, groups or roles. */
export function AttachPolicy({ policy, onClose, onDone }: { policy: ManagedPolicyView; onClose: () => void; onDone: (msg: string) => void }) {
  const users = useJson<{ users: { name: string }[] }>("/api/iam/users");
  const groups = useJson<{ groups: { name: string }[] }>("/api/iam/groups");
  const roles = useJson<{ roles: { name: string; serviceLinked: boolean }[] }>("/api/iam/roles");
  const [picked, setPicked] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const rows = [
    ...(users.data?.users ?? []).map((u) => ({ key: `user:${u.name}`, name: u.name, type: "User" })),
    ...(groups.data?.groups ?? []).map((g) => ({ key: `group:${g.name}`, name: g.name, type: "Group" })),
    ...(roles.data?.roles ?? []).filter((r) => !r.serviceLinked).map((r) => ({ key: `role:${r.name}`, name: r.name, type: "Role" })),
  ];
  return (
    <Modal
      wide
      title={`Attach ${policy.name}`}
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button
            className={btnPrimary}
            disabled={!picked.length}
            onClick={async () => {
              for (const k of picked) {
                const [kind, name] = k.split(/:(.*)/);
                const e = await mutate(`/api/iam/${kind}s/${encodeURIComponent(name)}`, "PATCH", { op: "attach", arn: policy.arn });
                if (e) return setErr(e);
              }
              onDone(`Policy ${policy.name} attached to ${picked.length} entit${picked.length === 1 ? "y" : "ies"}.`);
              onClose();
            }}
          >
            Attach policy
          </button>
        </>
      }
    >
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <DataTable rows={rows} rowKey={(r) => r.key} select="multi" selected={picked} onSelect={setPicked} search={(r, q) => r.name.toLowerCase().includes(q)} placeholder="Filter entities"
        columns={[{ header: "Name", cell: (r) => r.name }, { header: "Type", cell: (r) => r.type }]} />
    </Modal>
  );
}

// ---------- create ----------

export function CreatePolicy({ accountId }: { accountId: string }) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [doc, setDoc] = useState(EMPTY_POLICY);
  const [errors, setErrors] = useState<string[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState<IamTag[]>([]);
  const [busy, setBusy] = useState(false);
  const [fieldErrs, setFieldErrs] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);

  const next = async () => {
    setBusy(true);
    const r = await fetchSummary(doc);
    setBusy(false);
    setErrors(r.errors);
    if (!r.errors.length) {
      setSummary(r.summary);
      setStep(1);
      window.scrollTo(0, 0);
    }
  };
  const create = async () => {
    setBusy(true);
    const res = await fetch("/api/iam/policies", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, description, document: doc, tags: tags.filter((t) => t.key) }) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setFieldErrs(j.fields ?? {});
      setErr(j.error ?? "Couldn't create the policy.");
      return;
    }
    router.push(`/console/iam/policies?created=${encodeURIComponent(name)}`);
  };
  const nameErr = name && !/^[\w+=,.@-]{1,128}$/.test(name) ? "Use up to 128 alphanumeric and '+=,.@-_' characters." : fieldErrs.name;

  return (
    <Page crumbs={[{ label: "Policies", href: "/console/iam/policies" }, { label: "Create policy" }]}>
      <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
        <Steps steps={["Specify permissions", "Review and create"]} current={step} />
        <div className="min-w-0 space-y-4">
          {step === 0 ? (
            <>
              <PageHeader title="Specify permissions" topic="specify-permissions" description="Add permissions by selecting services, actions, resources, and conditions. Build permission statements using the JSON editor." />
              <PolicyEditor value={doc} onChange={(t) => (setDoc(t), setErrors([]))} accountId={accountId} errors={errors} />
              <div className="flex justify-end gap-2">
                <Link href="/console/iam/policies" className={btn}>Cancel</Link>
                <button className={btnPrimary} disabled={busy} onClick={next}>Next</button>
              </div>
            </>
          ) : (
            <>
              <PageHeader title="Review and create" topic="review-and-create" description="Review the permissions, specify details, and tags." />
              {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
              <Card title="Policy details">
                <label className="block max-w-xl text-sm">
                  <span className="font-bold">Policy name</span>
                  <span className="block text-[#414d5c]">Enter a meaningful name to identify this policy.</span>
                  <input className={`${field} mt-1 ${nameErr ? fieldError : ""}`} value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter a policy name" maxLength={128} />
                  {nameErr ? <span className="text-xs text-[#db0000]">{nameErr}</span> : <span className="text-xs text-[#414d5c]">Maximum 128 characters. Use alphanumeric and &apos;+=,.@-_&apos; characters.</span>}
                </label>
                <label className="mt-4 block max-w-xl text-sm">
                  <span className="font-bold">Description - <i className="font-normal">optional</i></span>
                  <span className="block text-[#414d5c]">Add a short explanation for this policy.</span>
                  <textarea className={`${field} mt-1`} rows={3} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
                  <span className="text-xs text-[#414d5c]">Maximum 1,000 characters.</span>
                </label>
              </Card>
              <Card title="Permissions defined in this policy" topic="permissions-defined-in-this-policy" actions={<button className={btn} onClick={() => setStep(0)}>Edit</button>}>
                <PolicySummary summary={summary} />
              </Card>
              <Card title={<>Add tags - <i className="font-normal">optional</i></>} topic="add-tags" description="Tags are key-value pairs that you can add to AWS resources to help identify, organize, or search for resources.">
                <TagsEditor tags={tags} onChange={setTags} />
              </Card>
              <div className="flex justify-end gap-2">
                <Link href="/console/iam/policies" className={btn}>Cancel</Link>
                <button className={btn} onClick={() => setStep(0)}>Previous</button>
                <button className={btnPrimary} disabled={busy || !name || !!nameErr} onClick={create}>Create policy</button>
              </div>
            </>
          )}
        </div>
      </div>
    </Page>
  );
}

// ---------- details ----------

type Detail = { policy: ManagedPolicyView; versions: PolicyVersionView[]; entities: { type: string; name: string; attachedAs: string }[] };

export function PolicyDetails({ arn, accountId, initialTab = "permissions" }: { arn: string; accountId: string; initialTab?: string }) {
  const { data, error, reload } = useJson<Detail>(`/api/iam/policies/item?arn=${encodeURIComponent(arn)}`);
  const [tab, setTab] = useState(initialTab);
  const [editing, setEditing] = useState(false);
  const [doc, setDoc] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [flash, setFlash] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [showJson, setShowJson] = useState(false);
  const router = useRouter();
  const [picked, setPicked] = useState<string[]>([]);
  const [verPick, setVerPick] = useState<string[]>([]);
  const [attaching, setAttaching] = useState(false);
  if (error) return <Page crumbs={[{ label: "Policies", href: "/console/iam/policies" }, { label: "Not found" }]}><Flash tone="error" message={error} onClose={() => router.push("/console/iam/policies")} /></Page>;
  if (!data) return <Page crumbs={[{ label: "Policies", href: "/console/iam/policies" }, { label: "…" }]}><p className="text-sm">Loading…</p></Page>;
  const p = data.policy;
  const custom = p.type === "Customer managed";
  const url = `/api/iam/policies/item?arn=${encodeURIComponent(arn)}`;

  if (editing)
    return (
      <Page crumbs={[{ label: "Policies", href: "/console/iam/policies" }, { label: p.name, href: policyHref(arn) }, { label: "Edit policy" }]}>
        <div className="space-y-4">
          <PageHeader title={`Modify permissions in ${p.name}`} topic="specify-permissions" description="Saving creates a new version and sets it as the default. A policy keeps up to 5 versions; the oldest non-default version is removed." />
          <PolicyEditor value={doc} onChange={(t) => (setDoc(t), setErrors([]))} accountId={accountId} errors={errors} />
          <div className="flex justify-end gap-2">
            <button className={btn} onClick={() => (setEditing(false), setDoc(p.document))}>Cancel</button>
            <button
              className={btnPrimary}
              onClick={async () => {
                const v = await fetchSummary(doc);
                if (v.errors.length) return setErrors(v.errors);
                const e = await mutate(url, "PATCH", { op: "createVersion", document: doc });
                if (e) return setErrors([e]);
                setEditing(false);
                setFlash(`Policy ${p.name} updated.`);
                reload();
              }}
            >
              Save changes
            </button>
          </div>
        </div>
      </Page>
    );

  return (
    <Page crumbs={[{ label: "Policies", href: "/console/iam/policies" }, { label: p.name }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <PageHeader title={p.name} topic="policies" actions={custom && <button className={btn} onClick={() => setDeleting(true)}>Delete</button>} />
      <Card title="Policy details" className="mt-4">
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="font-bold text-[#414d5c]">Type</dt><dd>{p.type}</dd></div>
          <div><dt className="font-bold text-[#414d5c]">Creation time</dt><dd>{fmtDate(p.createdAt)}</dd></div>
          <div><dt className="font-bold text-[#414d5c]">Edited time</dt><dd>{fmtDate(p.updatedAt)}</dd></div>
          <div className="min-w-0"><dt className="font-bold text-[#414d5c]">ARN</dt><dd className="break-all">{p.arn}</dd></div>
          <div className="sm:col-span-2 lg:col-span-4"><dt className="font-bold text-[#414d5c]">Description</dt><dd>{p.description || "-"}</dd></div>
        </dl>
      </Card>
      <div className="mt-6">
        <Tabs
          tabs={[
            { id: "permissions", label: "Permissions" },
            { id: "entities", label: "Entities attached" },
            { id: "versions", label: "Policy versions" },
            ...(custom ? [{ id: "tags", label: "Tags" }] : []),
          ]}
          active={tab}
          onChange={setTab}
        />
      </div>
      <div className="mt-4">
        {tab === "permissions" && (
          <Card
            title="Permissions defined in this policy"
            topic="permissions-defined-in-this-policy"
            actions={
              <>
                <div role="tablist" className="inline-flex overflow-hidden rounded-lg border border-[#424650] text-sm font-bold">
                  {["Summary", "JSON"].map((m) => (
                    <button key={m} role="tab" aria-selected={showJson === (m === "JSON")} onClick={() => setShowJson(m === "JSON")} className={`px-4 py-1 ${showJson === (m === "JSON") ? "bg-[#0f141a] text-white" : "bg-white"}`}>{m}</button>
                  ))}
                </div>
                {custom && <button className={btn} onClick={() => (setDoc(p.document), setEditing(true))}>Edit</button>}
              </>
            }
          >
            {showJson ? <JsonBlock value={p.document} className="max-h-[560px]" /> : <PolicySummary document={p.document} />}
          </Card>
        )}
        {tab === "entities" && (
          <Card
            title={<>Entities attached <span className="font-normal text-muted">({data.entities.length})</span></>}
            topic=""
            actions={
              <>
                <button
                  className={btn}
                  disabled={!picked.length}
                  onClick={async () => {
                    for (const k of picked) {
                      const [type, name, as] = k.split("|");
                      const e = await mutate(`/api/iam/${type.toLowerCase()}s/${encodeURIComponent(name)}`, "PATCH", as === "Permissions boundary" ? { op: "boundary", arn: null } : { op: "detach", arn });
                      if (e) return setErr(e);
                    }
                    setPicked([]);
                    setFlash("Policy detached.");
                    reload();
                  }}
                >
                  Detach
                </button>
                <button className={btnPrimary} onClick={() => setAttaching(true)}>Attach</button>
              </>
            }
          >
            <DataTable
              rows={data.entities}
              rowKey={(e) => `${e.type}|${e.name}|${e.attachedAs}`}
              select="multi"
              selected={picked}
              onSelect={setPicked}
              search={(e, q) => e.name.toLowerCase().includes(q)}
              placeholder="Filter entities"
              empty={<span>This policy isn&apos;t attached to any entity.</span>}
              columns={[
                { header: "Entity name", cell: (e) => <Link className="text-link hover:underline" href={`/console/iam/${e.type.toLowerCase()}s/${encodeURIComponent(e.name)}`}>{e.name}</Link> },
                { header: "Entity type", cell: (e) => e.type },
                { header: "Attached as", cell: (e) => e.attachedAs },
              ]}
            />
          </Card>
        )}
        {tab === "versions" && (
          <Card
            title={<>Policy versions <span className="font-normal text-muted">({data.versions.length})</span></>}
            description="You can keep up to 5 versions of a customer managed policy."
            actions={
              custom && (
                <>
                  <button className={btn} disabled={verPick.length !== 1 || data.versions.find((v) => v.versionId === verPick[0])?.isDefault}
                    onClick={async () => { const e = await mutate(url, "PATCH", { op: "setDefault", versionId: verPick[0] }); if (e) setErr(e); else { setFlash(`Version ${verPick[0]} is now the default.`); setVerPick([]); reload(); } }}>
                    Set as default
                  </button>
                  <button className={btn} disabled={!verPick.length}
                    onClick={async () => { for (const v of verPick) { const e = await mutate(url, "PATCH", { op: "deleteVersion", versionId: v }); if (e) return setErr(e); } setVerPick([]); reload(); }}>
                    Delete
                  </button>
                </>
              )
            }
          >
            <DataTable
              rows={data.versions}
              rowKey={(v) => v.versionId}
              select={custom ? "multi" : undefined}
              selected={verPick}
              onSelect={setVerPick}
              columns={[
                { header: "Version", cell: (v) => <span>{v.versionId}{v.isDefault && <b> (Default)</b>}</span> },
                { header: "Creation time", cell: (v) => fmtDate(v.createdAt) },
                { header: "Document", cell: (v) => <details><summary className="cursor-pointer text-link">View JSON</summary><JsonBlock value={v.document} className="mt-2 max-h-64 max-w-2xl" /></details> },
              ]}
            />
          </Card>
        )}
        {tab === "tags" && <PolicyTags arn={arn} tags={p.tags} onSaved={() => (setFlash("Tags saved."), reload())} />}
      </div>
      {deleting && (
        <ConfirmDelete kind="policy" name={p.name} onClose={() => setDeleting(false)} onConfirm={async () => {
          const e = await mutate(url, "DELETE");
          if (!e) router.push("/console/iam/policies");
          return e;
        }} />
      )}
      {attaching && <AttachPolicy policy={p} onClose={() => setAttaching(false)} onDone={(m) => (setFlash(m), reload())} />}
    </Page>
  );
}

function PolicyTags({ arn, tags: initial, onSaved }: { arn: string; tags: IamTag[]; onSaved: () => void }) {
  const [tags, setTags] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Card title="Tags" topic="add-tags" actions={<button className={btnPrimary} onClick={async () => { const e = await mutate(`/api/iam/policies/item?arn=${encodeURIComponent(arn)}`, "PATCH", { op: "meta", tags: tags.filter((t) => t.key) }); if (e) setErr(e); else onSaved(); }}>Save changes</button>}>
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <TagsEditor tags={tags} onChange={setTags} />
    </Card>
  );
}
