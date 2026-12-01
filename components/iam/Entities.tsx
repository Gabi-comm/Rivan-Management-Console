"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Modal } from "@/components/vpc/ui";
import { EMPTY_POLICY } from "@/lib/iam-policy-doc";
import type { IamTag, InlinePolicy } from "@/lib/iam-types";
import {
  Card, DataTable, Flash, JsonBlock, PageHeader, PolicyPicker, TagsEditor, btn, btnPrimary, field, mutate, policyHref, policyNameFromArn, usePolicies,
} from "./common";
import { PolicyEditor } from "./PolicyEditor";
import { fetchSummary } from "./PolicySummary";

type Kind = "user" | "group" | "role";
const LIMIT: Record<Kind, number> = { user: 2048, group: 5120, role: 10240 };

type PermRow = { key: string; name: string; type: string; arn?: string; inline?: InlinePolicy; via?: string };

/** Permissions tab: managed and inline policies, Add permissions menu, Remove, and the permissions boundary. */
export function PermissionsTab({
  kind,
  name,
  attached,
  inline,
  boundary,
  groupPolicies = [],
  accountId,
  readOnly,
  onChanged,
}: {
  kind: Kind;
  name: string;
  attached: string[];
  inline: InlinePolicy[];
  boundary?: string | null;
  groupPolicies?: { group: string; arn: string }[];
  accountId: string;
  readOnly?: boolean;
  onChanged: (msg: string) => void;
}) {
  const { data: pol } = usePolicies();
  const base = `/api/iam/${kind}s/${encodeURIComponent(name)}`;
  const [selected, setSelected] = useState<string[]>([]);
  const [menu, setMenu] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [inlineEdit, setInlineEdit] = useState<InlinePolicy | "new" | null>(null);
  const [boundaryEdit, setBoundaryEdit] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const typeOf = (arn: string) => pol?.policies.find((p) => p.arn === arn)?.type ?? (arn.includes(":aws:policy") ? "AWS managed" : "Customer managed");

  const rows: PermRow[] = [
    ...attached.map((arn) => ({ key: `m:${arn}`, name: policyNameFromArn(arn), type: typeOf(arn), arn, via: "Directly" })),
    ...inline.map((p) => ({ key: `i:${p.name}`, name: p.name, type: "Customer inline", inline: p, via: "Directly" })),
    ...groupPolicies.map((g) => ({ key: `g:${g.group}:${g.arn}`, name: policyNameFromArn(g.arn), type: typeOf(g.arn), arn: g.arn, via: `Group ${g.group}` })),
  ];

  if (inlineEdit)
    return (
      <InlinePolicyEditor
        kind={kind}
        entity={name}
        accountId={accountId}
        existing={inlineEdit === "new" ? null : inlineEdit}
        onCancel={() => setInlineEdit(null)}
        onSaved={(n) => {
          setInlineEdit(null);
          onChanged(`Policy ${n} saved.`);
        }}
      />
    );

  return (
    <div className="space-y-4">
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <Card
        title={<>Permissions policies <span className="font-normal text-muted">({rows.length})</span></>}
        topic="add-permissions"
        description={kind === "group" ? "You can attach up to 10 managed policies." : "You can attach up to 10 managed policies."}
        actions={
          !readOnly && (
            <>
              <button
                className={btn}
                disabled={!selected.length || selected.some((k) => k.startsWith("g:"))}
                onClick={async () => {
                  for (const k of selected) {
                    const e = k.startsWith("m:")
                      ? await mutate(base, "PATCH", { op: "detach", arn: k.slice(2) })
                      : await mutate(base, "PATCH", { op: "deleteInline", policyName: k.slice(2) });
                    if (e) return setErr(e);
                  }
                  setSelected([]);
                  onChanged(`Removed ${selected.length} polic${selected.length === 1 ? "y" : "ies"}.`);
                }}
              >
                Remove
              </button>
              <div className="relative">
                <button className={btnPrimary} aria-expanded={menu} onClick={() => setMenu(!menu)}>
                  Add permissions <ChevronDown size={15} />
                </button>
                {menu && (
                  <ul className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-line bg-white py-1 text-sm shadow-lg">
                    <li><button className="w-full px-3 py-1.5 text-left hover:bg-[#f0f7ff]" onClick={() => (setAttaching(true), setMenu(false))}>Attach policies</button></li>
                    <li><button className="w-full px-3 py-1.5 text-left hover:bg-[#f0f7ff]" onClick={() => (setInlineEdit("new"), setMenu(false))}>Create inline policy</button></li>
                  </ul>
                )}
              </div>
            </>
          )
        }
      >
        <DataTable
          rows={rows}
          rowKey={(r) => r.key}
          select={readOnly ? undefined : "multi"}
          selected={selected}
          onSelect={setSelected}
          search={(r, q) => r.name.toLowerCase().includes(q)}
          placeholder="Search"
          empty={<span>No policies attached.</span>}
          columns={[
            {
              header: "Policy name",
              cell: (r) =>
                r.inline ? (
                  <button className="text-link hover:underline" onClick={() => !readOnly && setInlineEdit(r.inline!)}>{r.name}</button>
                ) : (
                  <Link className="text-link hover:underline" href={policyHref(r.arn!)}>{r.name}</Link>
                ),
            },
            { header: "Type", cell: (r) => r.type },
            { header: "Attached via", cell: (r) => r.via },
          ]}
        />
      </Card>
      {boundary !== undefined && (
        <Card
          title="Permissions boundary"
          topic="permissions-boundary"
          description="Set a managed policy as the maximum permissions this identity can have. Its identity policies only take effect where the boundary also allows."
          actions={
            !readOnly && (
              <>
                {boundary && <button className={btn} onClick={async () => { const e = await mutate(base, "PATCH", { op: "boundary", arn: null }); if (e) setErr(e); else onChanged("Permissions boundary removed."); }}>Remove boundary</button>}
                <button className={btn} onClick={() => setBoundaryEdit(true)}>{boundary ? "Change boundary" : "Set permissions boundary"}</button>
              </>
            )
          }
        >
          {boundary ? (
            <p className="text-sm">
              <Link href={policyHref(boundary)} className="text-link hover:underline">{policyNameFromArn(boundary)}</Link> ({typeOf(boundary)})
            </p>
          ) : (
            <p className="text-sm text-[#414d5c]">Permissions boundary (not set)</p>
          )}
        </Card>
      )}
      {attaching && (
        <AttachModal
          title={`Attach policy to ${name}`}
          exclude={attached}
          max={10 - attached.length}
          onClose={() => setAttaching(false)}
          onSubmit={async (arns) => {
            const e = await mutate(base, "PATCH", { op: "attach", arns });
            if (!e) onChanged(`${arns.length} polic${arns.length === 1 ? "y" : "ies"} attached.`);
            return e;
          }}
        />
      )}
      {boundaryEdit && (
        <AttachModal
          title="Set permissions boundary"
          single
          onClose={() => setBoundaryEdit(false)}
          onSubmit={async ([arn]) => {
            const e = await mutate(base, "PATCH", { op: "boundary", arn });
            if (!e) onChanged("Permissions boundary set.");
            return e;
          }}
        />
      )}
    </div>
  );
}

function AttachModal({ title, exclude = [], max = 10, single, onSubmit, onClose }: { title: string; exclude?: string[]; max?: number; single?: boolean; onSubmit: (arns: string[]) => Promise<string | null>; onClose: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal
      wide
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className={btn} onClick={onClose}>Cancel</button>
          <button className={btnPrimary} disabled={!picked.length} onClick={async () => { const e = await onSubmit(picked); if (e) setErr(e); else onClose(); }}>
            {single ? "Set boundary" : "Add permissions"}
          </button>
        </>
      }
    >
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <PolicyPicker selected={picked} onChange={setPicked} exclude={exclude} max={Math.max(0, max)} single={single} />
    </Modal>
  );
}

function InlinePolicyEditor({ kind, entity, accountId, existing, onCancel, onSaved }: { kind: Kind; entity: string; accountId: string; existing: InlinePolicy | null; onCancel: () => void; onSaved: (name: string) => void }) {
  const [doc, setDoc] = useState(existing?.document ?? EMPTY_POLICY);
  const [name, setName] = useState(existing?.name ?? "");
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <PageHeader title={step === 0 ? "Specify permissions" : "Review and create"} topic={step === 0 ? "specify-permissions" : "review-and-create"} description={`Inline policy for ${kind} ${entity}. Inline policies are embedded in the ${kind} and deleted with it.`} />
      {step === 0 ? (
        <>
          <PolicyEditor value={doc} onChange={(t) => (setDoc(t), setErrors([]))} accountId={accountId} errors={errors} limit={LIMIT[kind]} />
          <div className="flex justify-end gap-2">
            <button className={btn} onClick={onCancel}>Cancel</button>
            <button className={btnPrimary} onClick={async () => { const r = await fetchSummary(doc, "identity", LIMIT[kind]); setErrors(r.errors); if (!r.errors.length) setStep(1); }}>Next</button>
          </div>
        </>
      ) : (
        <>
          {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
          <Card title="Policy details">
            <label className="block max-w-xl text-sm">
              <span className="font-bold">Policy name</span>
              <input className={`${field} mt-1`} value={name} disabled={!!existing} onChange={(e) => setName(e.target.value)} maxLength={128} placeholder="Enter a policy name" />
              <span className="text-xs text-[#414d5c]">Maximum 128 characters. Use alphanumeric and &apos;+=,.@-_&apos; characters.</span>
            </label>
          </Card>
          <Card title="Policy document">
            <JsonBlock value={doc} className="max-h-96" />
          </Card>
          <div className="flex justify-end gap-2">
            <button className={btn} onClick={onCancel}>Cancel</button>
            <button className={btn} onClick={() => setStep(0)}>Previous</button>
            <button
              className={btnPrimary}
              disabled={!name}
              onClick={async () => {
                const e = await mutate(`/api/iam/${kind}s/${encodeURIComponent(entity)}`, "PATCH", { op: "putInline", policyName: name, document: doc });
                if (e) setErr(e);
                else onSaved(name);
              }}
            >
              {existing ? "Save changes" : "Create policy"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Tags tab with save. */
export function TagsTab({ kind, name, tags: initial, onSaved }: { kind: "user" | "role"; name: string; tags: IamTag[]; onSaved: (msg: string) => void }) {
  const [tags, setTags] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Card
      title={<>Tags <span className="font-normal text-muted">({initial.length})</span></>}
      topic="add-tags"
      actions={<button className={btnPrimary} onClick={async () => { const e = await mutate(`/api/iam/${kind}s/${encodeURIComponent(name)}`, "PATCH", { op: "tags", tags: tags.filter((t) => t.key) }); if (e) setErr(e); else onSaved("Tags saved."); }}>Save changes</button>}
    >
      {err && <Flash tone="error" message={err} onClose={() => setErr(null)} />}
      <TagsEditor tags={tags} onChange={setTags} />
    </Card>
  );
}
