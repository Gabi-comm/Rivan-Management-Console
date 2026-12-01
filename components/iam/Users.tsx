"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { CopyButton, Modal, Tabs } from "@/components/vpc/ui";
import type { GroupView, IamTag, UserView } from "@/lib/iam-types";
import {
  Card, ConfirmDelete, DataTable, Flash, Page, PageHeader, PolicyPicker, Steps, TagsEditor, ago, btn, btnPrimary, field, fieldError, fmtDate, mutate,
  policyHref, policyNameFromArn, useJson,
} from "./common";
import { PermissionsTab, TagsTab } from "./Entities";

type Key = { accessKeyId: string; status: "Active" | "Inactive"; createdAt: number; lastUsed: { at: number; service: string; region: string } | null };
type CreatedKey = Key & { secretAccessKey: string };

function randomPassword() {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%^&*()_+-=[]{}"];
  const all = sets.join("");
  const pick = (s: string) => s[crypto.getRandomValues(new Uint32Array(1))[0] % s.length];
  const chars = [...sets.map(pick), ...Array.from({ length: 12 }, () => pick(all))];
  return chars.sort(() => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32 - 0.5).join("");
}

function downloadCsv(filename: string, rows: string[][]) {
  const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- list ----------

export function UsersList({ created }: { created?: string }) {
  const { data, loading, reload } = useJson<{ users: UserView[] }>("/api/iam/users");
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [flash, setFlash] = useState<string | null>(created ? `User ${created} created.` : null);
  const users = data?.users ?? [];
  return (
    <Page crumbs={[{ label: "Users" }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      <Card
        title={<>Users <span className="font-normal text-muted">({users.length})</span></>}
        topic="users"
        description="An IAM user is an identity with long-term credentials that is used to interact with AWS in an account."
        actions={
          <>
            <button className={btn} disabled={!selected.length} onClick={() => setDeleting(true)}>Delete</button>
            <Link href="/console/iam/users/create" className={btnPrimary}>Create user</Link>
          </>
        }
      >
        <DataTable
          rows={users}
          rowKey={(u) => u.name}
          select="multi"
          selected={selected}
          onSelect={setSelected}
          loading={loading}
          onRefresh={reload}
          search={(u, q) => u.name.toLowerCase().includes(q)}
          placeholder="Search"
          empty={<span>No users. <Link className="text-link" href="/console/iam/users/create">Create user</Link></span>}
          columns={[
            { header: "User name", sort: (u) => u.name.toLowerCase(), cell: (u) => <Link href={`/console/iam/users/${encodeURIComponent(u.name)}`} className="text-link hover:underline">{u.name}</Link> },
            { header: "Path", cell: (u) => u.path },
            { header: "Groups", sort: (u) => u.groups.length, cell: (u) => u.groups.length },
            { header: "Last activity", sort: (u) => u.lastActivity ?? 0, cell: (u) => (u.lastActivity ? ago(u.lastActivity) : "-") },
            { header: "MFA", cell: () => "-" },
            { header: "Password", cell: (u) => (u.consolePassword ? "Enabled" : "-") },
            { header: "Access keys", sort: (u) => u.accessKeyCount, cell: (u) => (u.accessKeyCount ? `${u.accessKeyCount} key${u.accessKeyCount === 1 ? "" : "s"}` : "-") },
            { header: "Creation time", sort: (u) => u.createdAt, cell: (u) => ago(u.createdAt) },
          ]}
        />
      </Card>
      {deleting && (
        <ConfirmDelete
          kind="user"
          name={selected.length === 1 ? selected[0] : "delete"}
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            for (const n of selected) {
              const e = await mutate(`/api/iam/users/${encodeURIComponent(n)}`, "DELETE");
              if (e) return e;
            }
            setFlash(`Deleted ${selected.join(", ")}.`);
            setSelected([]);
            reload();
            return null;
          }}
        >
          <p>Delete {selected.join(", ")}? Their access keys, console password and inline policies are deleted, and they&apos;re removed from their groups.</p>
        </ConfirmDelete>
      )}
    </Page>
  );
}

// ---------- create ----------

export function CreateUser({ accountId }: { accountId: string }) {
  const router = useRouter();
  const groups = useJson<{ groups: GroupView[] }>("/api/iam/groups");
  const users = useJson<{ users: UserView[] }>("/api/iam/users");
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [consoleOn, setConsoleOn] = useState(false);
  const [pwMode, setPwMode] = useState<"auto" | "custom">("auto");
  const [customPw, setCustomPw] = useState("");
  const [mode, setMode] = useState<"group" | "copy" | "attach">("group");
  const [pickedGroups, setPickedGroups] = useState<string[]>([]);
  const [copyFrom, setCopyFrom] = useState<string[]>([]);
  const [policies, setPolicies] = useState<string[]>([]);
  const [boundaryOn, setBoundaryOn] = useState(false);
  const [boundary, setBoundary] = useState<string[]>([]);
  const [tags, setTags] = useState<IamTag[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [password, setPassword] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameErr = name && !/^[\w+=,.@-]{1,64}$/.test(name) ? "Use up to 64 alphanumeric and '+=,.@-_' characters." : fields.name;
  const source = users.data?.users.find((u) => u.name === copyFrom[0]);
  const finalGroups = mode === "group" ? pickedGroups : mode === "copy" ? source?.groups ?? [] : [];
  const finalPolicies = mode === "attach" ? policies : mode === "copy" ? source?.attachedPolicies ?? [] : [];

  if (step === 3)
    return (
      <Page crumbs={[{ label: "Users", href: "/console/iam/users" }, { label: "Create user" }]}>
        <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
          <Steps steps={["Specify user details", "Set permissions", "Review and create", "Retrieve password"]} current={3} />
          <div className="space-y-4">
            <Flash message={`User ${name} created successfully. You can view and download the user's password below or email instructions to the user.`} onClose={() => {}} />
            <PageHeader title="Retrieve password" description="You can view and download the user's password below. This is the only time you can view this password." />
            <Card title="Console sign-in details">
              <dl className="space-y-3 text-sm">
                <div><dt className="font-bold text-[#414d5c]">Console sign-in URL</dt><dd className="break-all">{location.origin}/signin?account={accountId}</dd></div>
                <div><dt className="font-bold text-[#414d5c]">User name</dt><dd>{name}</dd></div>
                <div><dt className="font-bold text-[#414d5c]">Console password</dt><dd className="flex items-center gap-2 font-mono">{password}<CopyButton value={password ?? ""} label="" /></dd></div>
              </dl>
            </Card>
            <div className="flex justify-end gap-2">
              <button className={btn} onClick={() => downloadCsv(`${name}_credentials.csv`, [["User name", "Password", "Console sign-in URL"], [name, password ?? "", `${location.origin}/signin?account=${accountId}`]])}>Download .csv file</button>
              <button className={btnPrimary} onClick={() => router.push(`/console/iam/users?created=${encodeURIComponent(name)}`)}>Return to users list</button>
            </div>
          </div>
        </div>
      </Page>
    );

  return (
    <Page crumbs={[{ label: "Users", href: "/console/iam/users" }, { label: "Create user" }]}>
      <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
        <Steps steps={["Specify user details", "Set permissions", "Review and create", "Retrieve password"]} current={step} />
        <div className="min-w-0 space-y-4">
          {step === 0 && (
            <>
              <PageHeader title="Specify user details" topic="users" />
              <Card title="User details">
                <label className="block max-w-xl text-sm">
                  <span className="font-bold">User name</span>
                  <input className={`${field} mt-1 ${nameErr ? fieldError : ""}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
                  {nameErr ? <span className="text-xs text-[#db0000]">{nameErr}</span> : <span className="text-xs text-[#414d5c]">The user name can have up to 64 characters. Valid characters: A-Z, a-z, 0-9, and + = , . @ _ - (hyphen)</span>}
                </label>
                <label className="mt-4 flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={consoleOn} onChange={(e) => setConsoleOn(e.target.checked)} />
                  <span><b>Provide user access to the Rivan Console - optional</b><span className="block text-[#414d5c]">Gives the user a console password. Programmatic access uses access keys, which you create after the user exists.</span></span>
                </label>
                {consoleOn && (
                  <fieldset className="mt-3 space-y-2 pl-6 text-sm">
                    <legend className="font-bold">Console password</legend>
                    <label className="flex items-center gap-2"><input type="radio" checked={pwMode === "auto"} onChange={() => setPwMode("auto")} /> Autogenerated password</label>
                    <label className="flex items-center gap-2"><input type="radio" checked={pwMode === "custom"} onChange={() => setPwMode("custom")} /> Custom password</label>
                    {pwMode === "custom" && <input type="password" className={`${field} max-w-sm`} value={customPw} onChange={(e) => setCustomPw(e.target.value)} placeholder="Enter a custom password" aria-label="Custom password" autoComplete="new-password" />}
                    {pwMode === "custom" && customPw && customPw.length < 8 && <p className="text-xs text-[#db0000]">Use at least 8 characters.</p>}
                  </fieldset>
                )}
              </Card>
              <div className="flex justify-end gap-2">
                <Link href="/console/iam/users" className={btn}>Cancel</Link>
                <button className={btnPrimary} disabled={!name || !!nameErr || (consoleOn && pwMode === "custom" && customPw.length < 8)} onClick={() => setStep(1)}>Next</button>
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <PageHeader title="Set permissions" topic="add-permissions" description="Add user to an existing group or create a new one. Using groups is a best-practice way to manage user's permissions by job functions." />
              <Card title="Permissions options">
                <div className="grid gap-3 sm:grid-cols-3">
                  {([
                    ["group", "Add user to group", "Add user to an existing group. Using groups is a best-practice way to manage permissions by job function."],
                    ["copy", "Copy permissions", "Copy all group memberships and attached managed policies from an existing user."],
                    ["attach", "Attach policies directly", "Attach a managed policy directly to a user. As a best practice, attach policies to a group instead."],
                  ] as const).map(([id, t, d]) => (
                    <label key={id} className={`cursor-pointer rounded-xl border-2 p-3 text-sm ${mode === id ? "border-link bg-[#f0f7ff]" : "border-[#c6c6cd]"}`}>
                      <span className="flex items-center gap-2 font-bold"><input type="radio" checked={mode === id} onChange={() => setMode(id)} /> {t}</span>
                      <span className="mt-1 block text-[#414d5c]">{d}</span>
                    </label>
                  ))}
                </div>
              </Card>
              {mode === "group" && (
                <Card title={<>User groups <span className="font-normal text-muted">({groups.data?.groups.length ?? 0})</span></>} topic="user-groups" actions={<Link href="/console/iam/groups/create" target="_blank" className={btn}>Create group</Link>}>
                  <DataTable rows={groups.data?.groups ?? []} rowKey={(g) => g.name} select="multi" selected={pickedGroups} onSelect={setPickedGroups} onRefresh={groups.reload} loading={groups.loading}
                    search={(g, q) => g.name.toLowerCase().includes(q)} empty={<span>No groups yet.</span>}
                    columns={[{ header: "Group name", cell: (g) => g.name }, { header: "Users", cell: (g) => g.members.length }, { header: "Attached policies", cell: (g) => g.attachedPolicies.map(policyNameFromArn).join(", ") || "-" }]} />
                </Card>
              )}
              {mode === "copy" && (
                <Card title="Copy permissions from user">
                  <DataTable rows={users.data?.users ?? []} rowKey={(u) => u.name} select="single" selected={copyFrom} onSelect={setCopyFrom} search={(u, q) => u.name.toLowerCase().includes(q)} empty={<span>No other users.</span>}
                    columns={[{ header: "User name", cell: (u) => u.name }, { header: "Groups", cell: (u) => u.groups.join(", ") || "-" }, { header: "Attached policies", cell: (u) => u.attachedPolicies.map(policyNameFromArn).join(", ") || "-" }]} />
                </Card>
              )}
              {mode === "attach" && (
                <Card title="Permissions policies" topic="add-permissions">
                  <PolicyPicker selected={policies} onChange={setPolicies} />
                </Card>
              )}
              <Card title={<>Set permissions boundary - <i className="font-normal">optional</i></>} topic="permissions-boundary">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={boundaryOn} onChange={(e) => setBoundaryOn(e.target.checked)} /> Use a permissions boundary to control the maximum permissions</label>
                {boundaryOn && <div className="mt-3"><PolicyPicker selected={boundary} onChange={setBoundary} single /></div>}
              </Card>
              <div className="flex justify-end gap-2">
                <Link href="/console/iam/users" className={btn}>Cancel</Link>
                <button className={btn} onClick={() => setStep(0)}>Previous</button>
                <button className={btnPrimary} onClick={() => setStep(2)}>Next</button>
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <PageHeader title="Review and create" topic="review-and-create" description="Review your choices. After you create the user, you can view and download the autogenerated password, if enabled." />
              {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
              <Card title="User details">
                <dl className="grid gap-4 text-sm sm:grid-cols-3">
                  <div><dt className="font-bold text-[#414d5c]">User name</dt><dd>{name}</dd></div>
                  <div><dt className="font-bold text-[#414d5c]">Console password type</dt><dd>{consoleOn ? (pwMode === "auto" ? "Autogenerated" : "Custom password") : "None"}</dd></div>
                  <div><dt className="font-bold text-[#414d5c]">Permissions boundary</dt><dd>{boundaryOn && boundary[0] ? policyNameFromArn(boundary[0]) : "(not set)"}</dd></div>
                </dl>
              </Card>
              <Card title="Permissions summary">
                <ul className="space-y-1 text-sm">
                  {finalGroups.map((g) => <li key={g}>Group: <b>{g}</b></li>)}
                  {finalPolicies.map((p) => <li key={p}>Policy: <Link className="text-link" target="_blank" href={policyHref(p)}>{policyNameFromArn(p)}</Link></li>)}
                  {!finalGroups.length && !finalPolicies.length && <li className="flex items-center gap-2 text-[#8d6605]"><AlertTriangle size={15} /> This user has no permissions.</li>}
                </ul>
              </Card>
              <Card title={<>Tags - <i className="font-normal">optional</i></>} topic="add-tags"><TagsEditor tags={tags} onChange={setTags} /></Card>
              <div className="flex justify-end gap-2">
                <Link href="/console/iam/users" className={btn}>Cancel</Link>
                <button className={btn} onClick={() => setStep(1)}>Previous</button>
                <button
                  className={btnPrimary}
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    const pw = consoleOn ? (pwMode === "auto" ? randomPassword() : customPw) : null;
                    const res = await fetch("/api/iam/users", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ name, groups: finalGroups, policies: finalPolicies, boundary: boundaryOn ? boundary[0] : null, tags: tags.filter((t) => t.key), consolePassword: pw }),
                    });
                    const j = await res.json().catch(() => ({}));
                    setBusy(false);
                    if (!res.ok) {
                      setFields(j.fields ?? {});
                      return setErr(j.error ?? "Couldn't create the user.");
                    }
                    if (pw) {
                      setPassword(pw);
                      setStep(3);
                    } else router.push(`/console/iam/users?created=${encodeURIComponent(name)}`);
                  }}
                >
                  Create user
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

export function UserDetails({ name, accountId }: { name: string; accountId: string }) {
  const { data, error, reload } = useJson<{ user: UserView; keys: Key[] }>(`/api/iam/users/${encodeURIComponent(name)}`);
  const groups = useJson<{ groups: GroupView[] }>("/api/iam/groups");
  const router = useRouter();
  const [tab, setTab] = useState("permissions");
  const [flash, setFlash] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [newKey, setNewKey] = useState<CreatedKey | null>(null);
  const [delKey, setDelKey] = useState<string | null>(null);
  const [pwModal, setPwModal] = useState(false);
  const [pw, setPw] = useState("");
  const [pickGroups, setPickGroups] = useState<string[] | null>(null);
  const done = (m: string) => (setFlash(m), reload(), groups.reload());
  if (error) return <Page crumbs={[{ label: "Users", href: "/console/iam/users" }, { label: name }]}><Flash tone="error" message={error} onClose={() => router.push("/console/iam/users")} /></Page>;
  if (!data) return <Page crumbs={[{ label: "Users", href: "/console/iam/users" }, { label: name }]}><p className="text-sm">Loading…</p></Page>;
  const u = data.user;
  const url = `/api/iam/users/${encodeURIComponent(u.name)}`;
  const groupPolicies = (groups.data?.groups ?? []).filter((g) => u.groups.some((x) => x.toLowerCase() === g.name.toLowerCase())).flatMap((g) => g.attachedPolicies.map((arn) => ({ group: g.name, arn })));

  return (
    <Page crumbs={[{ label: "Users", href: "/console/iam/users" }, { label: u.name }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <PageHeader title={u.name} topic="users" actions={<button className={btn} onClick={() => setDeleting(true)}>Delete</button>} />
      <Card title="Summary" className="mt-4">
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0"><dt className="font-bold text-[#414d5c]">ARN</dt><dd className="flex items-start gap-1 break-all">{u.arn} <CopyButton value={u.arn} /></dd></div>
          <div><dt className="font-bold text-[#414d5c]">Console access</dt><dd>{u.consolePassword ? "Enabled without MFA" : "Disabled"}</dd></div>
          <div className="min-w-0"><dt className="font-bold text-[#414d5c]">Access keys</dt><dd className="break-all">{data.keys.length ? data.keys.map((k) => `${k.accessKeyId} - ${k.status}`).join(", ") : "Create access key"}</dd></div>
          <div><dt className="font-bold text-[#414d5c]">Created</dt><dd>{fmtDate(u.createdAt)}</dd></div>
          <div><dt className="font-bold text-[#414d5c]">Last console sign-in</dt><dd>{u.lastActivity ? ago(u.lastActivity) : "-"}</dd></div>
        </dl>
      </Card>
      <div className="mt-6">
        <Tabs tabs={[{ id: "permissions", label: "Permissions" }, { id: "groups", label: "Groups" }, { id: "tags", label: `Tags (${u.tags.length})` }, { id: "credentials", label: "Security credentials" }]} active={tab} onChange={setTab} />
      </div>
      <div className="mt-4">
        {tab === "permissions" && (
          <PermissionsTab kind="user" name={u.name} attached={u.attachedPolicies} inline={u.inlinePolicies} boundary={u.boundary} groupPolicies={groupPolicies} accountId={accountId} onChanged={done} />
        )}
        {tab === "groups" && (
          <Card
            title={<>User groups membership <span className="font-normal text-muted">({u.groups.length})</span></>}
            topic="user-groups"
            actions={<button className={btnPrimary} onClick={() => setPickGroups(u.groups)}>Add user to groups</button>}
          >
            <DataTable
              rows={(groups.data?.groups ?? []).filter((g) => u.groups.some((x) => x.toLowerCase() === g.name.toLowerCase()))}
              rowKey={(g) => g.name}
              empty={<span>This user isn&apos;t in any group.</span>}
              columns={[
                { header: "Group name", cell: (g) => <Link className="text-link hover:underline" href={`/console/iam/groups/${encodeURIComponent(g.name)}`}>{g.name}</Link> },
                { header: "Attached policies", cell: (g) => g.attachedPolicies.map(policyNameFromArn).join(", ") || "-" },
                { header: "", cell: (g) => <button className="text-link hover:underline" onClick={async () => { const e = await mutate(url, "PATCH", { op: "groups", groups: u.groups.filter((x) => x !== g.name) }); if (e) setErr(e); else done(`Removed from ${g.name}.`); }}>Remove</button> },
              ]}
            />
          </Card>
        )}
        {tab === "tags" && <TagsTab kind="user" name={u.name} tags={u.tags} onSaved={done} />}
        {tab === "credentials" && (
          <div className="space-y-4">
            <Card title="Console sign-in" topic="security-credentials" actions={<button className={btn} onClick={() => (setPw(""), setPwModal(true))}>{u.consolePassword ? "Manage console access" : "Enable console access"}</button>}>
              <p className="text-sm">Console password: {u.consolePassword ? "Set" : "Not enabled"}</p>
            </Card>
            <Card
              title={<>Access keys <span className="font-normal text-muted">({data.keys.length})</span></>}
              topic="security-credentials"
              description="Use access keys to send programmatic calls to Rivan from the AWS CLI, SDKs, or direct API calls. You can have a maximum of two access keys (active or inactive) at a time."
              actions={
                <button
                  className={btnPrimary}
                  disabled={data.keys.length >= 2}
                  onClick={async () => {
                    const res = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "createKey" }) });
                    const j = await res.json().catch(() => ({}));
                    if (!res.ok) return setErr(j.error ?? "Couldn't create the key.");
                    setNewKey(j as CreatedKey);
                    reload();
                  }}
                >
                  Create access key
                </button>
              }
            >
              {data.keys.length === 0 ? (
                <p className="text-sm text-[#414d5c]">No access keys. As a best practice, avoid long-term credentials; use roles where you can.</p>
              ) : (
                <div className="space-y-3">
                  {data.keys.map((k) => (
                    <div key={k.accessKeyId} className="flex flex-wrap items-center gap-4 rounded-lg border border-line px-4 py-3 text-sm">
                      <div className="min-w-0">
                        <div className="font-mono font-bold">{k.accessKeyId}</div>
                        <div className="text-[#414d5c]">Created {fmtDate(k.createdAt)} · Last used {k.lastUsed ? `${ago(k.lastUsed.at)} (${k.lastUsed.service}, ${k.lastUsed.region})` : "never"}</div>
                      </div>
                      <span className={k.status === "Active" ? "font-bold text-[#00802f]" : "text-[#414d5c]"}>{k.status}</span>
                      <div className="ml-auto flex gap-2">
                        <button className={btn} onClick={async () => { const e = await mutate(url, "PATCH", { op: "keyStatus", accessKeyId: k.accessKeyId, status: k.status === "Active" ? "Inactive" : "Active" }); if (e) setErr(e); else done(`Access key ${k.status === "Active" ? "deactivated" : "activated"}.`); }}>
                          {k.status === "Active" ? "Deactivate" : "Activate"}
                        </button>
                        <button className={btn} disabled={k.status === "Active"} title={k.status === "Active" ? "Deactivate the key before deleting it" : undefined} onClick={() => setDelKey(k.accessKeyId)}>Delete</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        )}
      </div>
      {newKey && (
        <Modal
          title="Retrieve access keys"
          onClose={() => setNewKey(null)}
          footer={
            <>
              <button className={btn} onClick={() => downloadCsv(`${u.name}_accessKeys.csv`, [["Access key ID", "Secret access key"], [newKey.accessKeyId, newKey.secretAccessKey]])}>Download .csv file</button>
              <button className={btnPrimary} onClick={() => setNewKey(null)}>Done</button>
            </>
          }
        >
          <p className="mb-3 flex items-start gap-2 rounded-lg border border-[#8d6605] bg-[#fffce9] px-3 py-2 text-sm">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[#8d6605]" /> This is the only time the secret access key can be viewed or downloaded. You can&apos;t recover it later.
          </p>
          <dl className="space-y-3 text-sm">
            <div><dt className="font-bold text-[#414d5c]">Access key</dt><dd className="flex items-center gap-2 font-mono">{newKey.accessKeyId}<CopyButton value={newKey.accessKeyId} /></dd></div>
            <div><dt className="font-bold text-[#414d5c]">Secret access key</dt><dd className="flex items-center gap-2 break-all font-mono">{newKey.secretAccessKey}<CopyButton value={newKey.secretAccessKey} /></dd></div>
          </dl>
          <p className="mt-3 text-xs text-[#414d5c]">In RivanShell, run <code>aws configure</code> and paste these values to act as {u.name}.</p>
        </Modal>
      )}
      {delKey && (
        <ConfirmDelete kind="access key" name={delKey} onClose={() => setDelKey(null)} onConfirm={async () => { const e = await mutate(url, "PATCH", { op: "deleteKey", accessKeyId: delKey }); if (!e) done("Access key deleted."); return e; }}>
          <p>Applications using this key stop working. This can&apos;t be undone.</p>
        </ConfirmDelete>
      )}
      {pwModal && (
        <Modal
          title="Manage console access"
          onClose={() => setPwModal(false)}
          footer={
            <>
              {u.consolePassword && <button className={btn} onClick={async () => { const e = await mutate(url, "PATCH", { op: "password", password: null }); setPwModal(false); if (e) setErr(e); else done("Console access disabled."); }}>Disable</button>}
              <button className={btnPrimary} disabled={pw.length < 8} onClick={async () => { const e = await mutate(url, "PATCH", { op: "password", password: pw }); setPwModal(false); if (e) setErr(e); else done("Console password set."); }}>Apply</button>
            </>
          }
        >
          <label className="block text-sm">
            <span className="font-bold">New console password</span>
            <input type="password" autoComplete="new-password" className={`${field} mt-1`} value={pw} onChange={(e) => setPw(e.target.value)} />
            <span className="text-xs text-[#414d5c]">At least 8 characters.</span>
          </label>
        </Modal>
      )}
      {pickGroups && (
        <Modal
          wide
          title={`Add ${u.name} to groups`}
          onClose={() => setPickGroups(null)}
          footer={<><button className={btn} onClick={() => setPickGroups(null)}>Cancel</button><button className={btnPrimary} onClick={async () => { const e = await mutate(url, "PATCH", { op: "groups", groups: pickGroups }); setPickGroups(null); if (e) setErr(e); else done("Group membership updated."); }}>Add to groups</button></>}
        >
          <DataTable rows={groups.data?.groups ?? []} rowKey={(g) => g.name} select="multi" selected={pickGroups} onSelect={setPickGroups} search={(g, q) => g.name.toLowerCase().includes(q)} empty={<span>No groups. <Link className="text-link" href="/console/iam/groups/create">Create group</Link></span>}
            columns={[{ header: "Group name", cell: (g) => g.name }, { header: "Attached policies", cell: (g) => g.attachedPolicies.map(policyNameFromArn).join(", ") || "-" }]} />
        </Modal>
      )}
      {deleting && (
        <ConfirmDelete kind="user" name={u.name} onClose={() => setDeleting(false)} onConfirm={async () => { const e = await mutate(url, "DELETE"); if (!e) router.push("/console/iam/users"); return e; }} />
      )}
    </Page>
  );
}
