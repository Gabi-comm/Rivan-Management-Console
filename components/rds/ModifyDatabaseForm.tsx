"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { RDS_CLASSES } from "@/lib/rds-catalog";
import { ErrorAlert, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";

export type ModifyData = {
  id: string;
  identifier: string;
  state: string;
  instanceClass: string;
  storageGb: number;
  public: boolean;
  backupRetention: number;
  paramGroupId: string;
  deletionProtection: boolean;
  securityGroupIds: string[];
  family: string;
  paramGroups: { id: string; label: string }[];
  securityGroups: { id: string; label: string }[];
};

function Row({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="font-bold">{label}</span>
      {hint && <span className="block text-xs text-muted">{hint}</span>}
      <span className="mt-1 block">{children}</span>
      {error && <span className="mt-1 block text-xs text-[#db0000]">{error}</span>}
    </label>
  );
}

export function ModifyDatabaseForm({ data }: { data: ModifyData }) {
  const router = useRouter();
  const [instanceClass, setClass] = useState(data.instanceClass);
  const [storageGb, setStorage] = useState(String(data.storageGb));
  const [password, setPassword] = useState("");
  const [isPublic, setPublic] = useState(data.public);
  const [backupRetention, setBackup] = useState(String(data.backupRetention));
  const [paramGroupId, setPg] = useState(data.paramGroupId);
  const [deletionProtection, setProtection] = useState(data.deletionProtection);
  const [sgIds, setSgIds] = useState(data.securityGroupIds);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const restarts = instanceClass !== data.instanceClass || isPublic !== data.public;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const body: Record<string, unknown> = {};
    if (instanceClass !== data.instanceClass) body.instanceClass = instanceClass;
    if (Number(storageGb) !== data.storageGb) body.storageGb = Number(storageGb);
    if (password) body.password = password;
    if (isPublic !== data.public) body.public = isPublic;
    if (Number(backupRetention) !== data.backupRetention) body.backupRetention = Number(backupRetention);
    if (paramGroupId !== data.paramGroupId) body.paramGroupId = paramGroupId || null;
    if (deletionProtection !== data.deletionProtection) body.deletionProtection = deletionProtection;
    if (sgIds.join() !== data.securityGroupIds.join()) body.securityGroupIds = sgIds;
    const res = await send(`/api/rds/instances/${data.id}`, "PATCH", body);
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.error ?? "Couldn't modify the DB instance.");
      return;
    }
    router.push(`/console/rds/databases/${data.id}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="max-w-3xl space-y-5 px-4 pb-12 pt-4 sm:px-6">
      <h1 className="text-2xl font-bold">Modify DB instance: {data.identifier}</h1>
      <ErrorAlert message={error} />
      <section className="space-y-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Settings</h2>
        <Row label="New master password" hint="Leave empty to keep the current one. 8 to 41 characters, not / ' &quot; @ or spaces." error={errors.password}>
          <input type="password" className={`${field} ${errors.password ? fieldError : ""}`} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Row>
      </section>
      <section className="space-y-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Instance configuration</h2>
        <Row label="DB instance class" error={errors.instanceClass}>
          <select className={field} value={instanceClass} onChange={(e) => setClass(e.target.value)}>
            {RDS_CLASSES.map((c) => <option key={c.id} value={c.id}>{c.id} ({c.vcpu} vCPUs, {c.memGiB} GiB RAM) – {c.lab}</option>)}
          </select>
        </Row>
        <Row label="Allocated storage (GiB)" hint="Storage can grow but not shrink." error={errors.storageGb}>
          <input type="number" className={`${field} ${errors.storageGb ? fieldError : ""}`} value={storageGb} onChange={(e) => setStorage(e.target.value)} />
        </Row>
      </section>
      <section className="space-y-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Connectivity</h2>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={isPublic} onChange={(e) => setPublic(e.target.checked)} />
          <span><b>Publicly accessible</b><span className="block text-xs text-muted">Gives the database a port on the Rivan server.</span></span>
        </label>
        <fieldset className="text-sm">
          <legend className="font-bold">VPC security groups</legend>
          <div className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-[#8c8c94] px-3 py-2">
            {data.securityGroups.map((g) => (
              <label key={g.id} className="flex items-center gap-2 py-0.5">
                <input type="checkbox" checked={sgIds.includes(g.id)} onChange={(e) => setSgIds(e.target.checked ? [...sgIds, g.id] : sgIds.filter((x) => x !== g.id))} />
                {g.label}
              </label>
            ))}
          </div>
          {errors.securityGroupIds && <span className="mt-1 block text-xs text-[#db0000]">{errors.securityGroupIds}</span>}
        </fieldset>
      </section>
      <section className="space-y-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Additional configuration</h2>
        <Row label="DB parameter group" hint="A new group applies after the next reboot." error={errors.paramGroupId}>
          <select className={field} value={paramGroupId} onChange={(e) => setPg(e.target.value)}>
            <option value="">default.{data.family}</option>
            {data.paramGroups.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </Row>
        <Row label="Backup retention period (days)" hint="0 turns automated backups off." error={errors.backupRetention}>
          <input type="number" className={field} value={backupRetention} onChange={(e) => setBackup(e.target.value)} min={0} max={35} />
        </Row>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={deletionProtection} onChange={(e) => setProtection(e.target.checked)} />
          <b>Enable deletion protection</b>
        </label>
      </section>
      {restarts && (
        <p className="rounded-lg border-l-4 border-[#ed7100] bg-[#fffaf5] px-4 py-3 text-sm">
          Changing the instance class or public access restarts the database right away. Connections drop for a short time.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Link href={`/console/rds/databases/${data.id}`} className={btn}>Cancel</Link>
        <button className={btnPrimary} disabled={busy}>{busy ? "Applying…" : "Apply immediately"}</button>
      </div>
    </form>
  );
}
