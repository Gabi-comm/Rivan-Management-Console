"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Modal, Tabs } from "@/components/vpc/ui";
import type { GroupView, UserView } from "@/lib/iam-types";
import { Card, ConfirmDelete, DataTable, Flash, Page, PageHeader, PolicyPicker, ago, btn, btnPrimary, field, fieldError, fmtDate, mutate, useJson } from "./common";
import { PermissionsTab } from "./Entities";

export function GroupsList({ created }: { created?: string }) {
  const { data, loading, reload } = useJson<{ groups: GroupView[] }>("/api/iam/groups");
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [flash, setFlash] = useState<string | null>(created ? `User group ${created} created.` : null);
  const groups = data?.groups ?? [];
  return (
    <Page crumbs={[{ label: "User groups" }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      <Card
        title={<>User groups <span className="font-normal text-muted">({groups.length})</span></>}
        topic="user-groups"
        description="A user group is a collection of IAM users. Use groups to specify permissions for a collection of users."
        actions={
          <>
            <button className={btn} disabled={!selected.length} onClick={() => setDeleting(true)}>Delete</button>
            <Link href="/console/iam/groups/create" className={btnPrimary}>Create group</Link>
          </>
        }
      >
        <DataTable
          rows={groups}
          rowKey={(g) => g.name}
          select="multi"
          selected={selected}
          onSelect={setSelected}
          loading={loading}
          onRefresh={reload}
          search={(g, q) => g.name.toLowerCase().includes(q)}
          empty={<span>No user groups. <Link className="text-link" href="/console/iam/groups/create">Create group</Link></span>}
          columns={[
            { header: "Group name", sort: (g) => g.name.toLowerCase(), cell: (g) => <Link className="text-link hover:underline" href={`/console/iam/groups/${encodeURIComponent(g.name)}`}>{g.name}</Link> },
            { header: "Users", sort: (g) => g.members.length, cell: (g) => g.members.length },
            { header: "Permissions", cell: (g) => (g.attachedPolicies.length + g.inlinePolicies.length ? "Defined" : "Not defined") },
            { header: "Creation time", sort: (g) => g.createdAt, cell: (g) => ago(g.createdAt) },
          ]}
        />
      </Card>
      {deleting && (
        <ConfirmDelete
          kind="user group"
          name={selected.length === 1 ? selected[0] : "delete"}
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            for (const n of selected) {
              const e = await mutate(`/api/iam/groups/${encodeURIComponent(n)}`, "DELETE");
              if (e) return e;
            }
            setFlash(`Deleted ${selected.join(", ")}.`);
            setSelected([]);
            reload();
            return null;
          }}
        >
          <p>Delete {selected.join(", ")}? Members lose the permissions they get from the group.</p>
        </ConfirmDelete>
      )}
    </Page>
  );
}

export function CreateGroup() {
  const router = useRouter();
  const users = useJson<{ users: UserView[] }>("/api/iam/users");
  const [name, setName] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [policies, setPolicies] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const nameErr = name && !/^[\w+=,.@-]{1,128}$/.test(name) ? "Use up to 128 alphanumeric and '+=,.@-_' characters." : null;
  return (
    <Page crumbs={[{ label: "User groups", href: "/console/iam/groups" }, { label: "Create user group" }]}>
      <div className="space-y-4">
        <PageHeader title="Create user group" topic="user-groups" />
        {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
        <Card title="Name the group">
          <label className="block max-w-xl text-sm">
            <span className="font-bold">User group name</span>
            <span className="block text-[#414d5c]">Enter a meaningful name to identify this group.</span>
            <input className={`${field} mt-1 ${nameErr ? fieldError : ""}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={128} />
            {nameErr ? <span className="text-xs text-[#db0000]">{nameErr}</span> : <span className="text-xs text-[#414d5c]">Maximum 128 characters. Use alphanumeric and &apos;+=,.@-_&apos; characters.</span>}
          </label>
        </Card>
        <Card title={<>Add users to the group - <i className="font-normal">optional</i> <span className="font-normal text-muted">({users.data?.users.length ?? 0})</span></>}>
          <DataTable rows={users.data?.users ?? []} rowKey={(u) => u.name} select="multi" selected={members} onSelect={setMembers} search={(u, q) => u.name.toLowerCase().includes(q)} empty={<span>No users yet.</span>}
            columns={[{ header: "User name", cell: (u) => u.name }, { header: "Groups", cell: (u) => u.groups.length }, { header: "Creation time", cell: (u) => ago(u.createdAt) }]} />
        </Card>
        <Card title={<>Attach permissions policies - <i className="font-normal">optional</i></>} topic="add-permissions" description="You can attach up to 10 policies to this user group. All the users in this group will have permissions that are defined in the selected policies.">
          <PolicyPicker selected={policies} onChange={setPolicies} />
        </Card>
        <div className="flex justify-end gap-2">
          <Link href="/console/iam/groups" className={btn}>Cancel</Link>
          <button
            className={btnPrimary}
            disabled={!name || !!nameErr}
            onClick={async () => {
              const res = await fetch("/api/iam/groups", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, users: members, policies }) });
              const j = await res.json().catch(() => ({}));
              if (!res.ok) return setErr(j.error ?? "Couldn't create the group.");
              router.push(`/console/iam/groups?created=${encodeURIComponent(name)}`);
            }}
          >
            Create user group
          </button>
        </div>
      </div>
    </Page>
  );
}

export function GroupDetails({ name, accountId }: { name: string; accountId: string }) {
  const { data, error, reload } = useJson<{ group: GroupView }>(`/api/iam/groups/${encodeURIComponent(name)}`);
  const users = useJson<{ users: UserView[] }>("/api/iam/users");
  const router = useRouter();
  const [tab, setTab] = useState("users");
  const [flash, setFlash] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [adding, setAdding] = useState<string[] | null>(null);
  const done = (m: string) => (setFlash(m), reload(), users.reload());
  if (error) return <Page crumbs={[{ label: "User groups", href: "/console/iam/groups" }, { label: name }]}><Flash tone="error" message={error} onClose={() => router.push("/console/iam/groups")} /></Page>;
  if (!data) return <Page crumbs={[{ label: "User groups", href: "/console/iam/groups" }, { label: name }]}><p className="text-sm">Loading…</p></Page>;
  const g = data.group;
  const url = `/api/iam/groups/${encodeURIComponent(g.name)}`;
  const memberRows = (users.data?.users ?? []).filter((u) => g.members.includes(u.name));
  return (
    <Page crumbs={[{ label: "User groups", href: "/console/iam/groups" }, { label: g.name }]}>
      {flash && <Flash message={flash} onClose={() => setFlash(null)} />}
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <PageHeader title={g.name} topic="user-groups" actions={<button className={btn} onClick={() => setDeleting(true)}>Delete</button>} />
      <Card title="Summary" className="mt-4">
        <dl className="grid gap-4 text-sm sm:grid-cols-3">
          <div><dt className="font-bold text-[#414d5c]">User group name</dt><dd>{g.name}</dd></div>
          <div><dt className="font-bold text-[#414d5c]">Creation time</dt><dd>{fmtDate(g.createdAt)}</dd></div>
          <div className="min-w-0"><dt className="font-bold text-[#414d5c]">ARN</dt><dd className="break-all">{g.arn}</dd></div>
        </dl>
      </Card>
      <div className="mt-6"><Tabs tabs={[{ id: "users", label: "Users" }, { id: "permissions", label: "Permissions" }]} active={tab} onChange={setTab} /></div>
      <div className="mt-4">
        {tab === "users" && (
          <Card
            title={<>Users in this group <span className="font-normal text-muted">({g.members.length})</span></>}
            description="An IAM user is an entity that you create in AWS to represent the person or application that uses it to interact with AWS."
            actions={
              <>
                <button className={btn} disabled={!picked.length} onClick={async () => { const e = await mutate(url, "PATCH", { op: "members", users: g.members.filter((m) => !picked.includes(m)) }); if (e) setErr(e); else { setPicked([]); done("Users removed."); } }}>Remove</button>
                <button className={btnPrimary} onClick={() => setAdding(g.members)}>Add users</button>
              </>
            }
          >
            <DataTable rows={memberRows} rowKey={(u) => u.name} select="multi" selected={picked} onSelect={setPicked} search={(u, q) => u.name.toLowerCase().includes(q)} empty={<span>No users in this group.</span>}
              columns={[{ header: "User name", cell: (u) => <Link className="text-link hover:underline" href={`/console/iam/users/${encodeURIComponent(u.name)}`}>{u.name}</Link> }, { header: "Last activity", cell: (u) => (u.lastActivity ? ago(u.lastActivity) : "-") }, { header: "Creation time", cell: (u) => ago(u.createdAt) }]} />
          </Card>
        )}
        {tab === "permissions" && <PermissionsTab kind="group" name={g.name} attached={g.attachedPolicies} inline={g.inlinePolicies} accountId={accountId} onChanged={done} />}
      </div>
      {adding && (
        <Modal wide title={`Add users to ${g.name}`} onClose={() => setAdding(null)}
          footer={<><button className={btn} onClick={() => setAdding(null)}>Cancel</button><button className={btnPrimary} onClick={async () => { const e = await mutate(url, "PATCH", { op: "members", users: adding }); setAdding(null); if (e) setErr(e); else done("Group membership updated."); }}>Add users</button></>}>
          <DataTable rows={users.data?.users ?? []} rowKey={(u) => u.name} select="multi" selected={adding} onSelect={setAdding} search={(u, q) => u.name.toLowerCase().includes(q)} empty={<span>No users.</span>}
            columns={[{ header: "User name", cell: (u) => u.name }, { header: "Groups", cell: (u) => u.groups.join(", ") || "-" }]} />
        </Modal>
      )}
      {deleting && <ConfirmDelete kind="user group" name={g.name} onClose={() => setDeleting(false)} onConfirm={async () => { const e = await mutate(url, "DELETE"); if (!e) router.push("/console/iam/groups"); return e; }} />}
    </Page>
  );
}
