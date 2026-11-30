"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { HOURLY_PRICES } from "@/lib/pricing";
import { RDS_CLASSES, RDS_ENGINES, familyOf } from "@/lib/rds-catalog";
import { ErrorAlert, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { copyText } from "@/lib/clipboard";

type Opt = { id: string; label: string; vpcId?: string | null; family?: string; engine?: string; major?: string; azs?: string[] };
export type CreateOptions = { subnetGroups: Opt[]; securityGroups: Opt[]; paramGroups: Opt[]; optionGroups: Opt[]; region: string; hasNetwork: boolean };

const TEMPLATES = [
  { id: "production", label: "Production", hint: "High availability settings and deletion protection.", cls: "db.t3.medium", backup: 7, protect: true },
  { id: "dev", label: "Dev/Test", hint: "For development outside a production environment.", cls: "db.t3.small", backup: 1, protect: false },
  { id: "free", label: "Free tier", hint: "The smallest class, to learn and try things out.", cls: "db.t3.micro", backup: 1, protect: false },
];

function Section({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <h2 className="text-lg font-bold">{title}</h2>
      {hint && <p className="mt-0.5 text-sm text-[#414d5c]">{hint}</p>}
      <div className="mt-3 space-y-4">{children}</div>
    </section>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="font-bold">{label}</span>
      {hint && <span className="block text-xs text-muted">{hint}</span>}
      <span className="mt-1 block">{children}</span>
      {error && <span className="mt-1 block text-xs text-[#db0000]">{error}</span>}
    </label>
  );
}

export function CreateDatabaseForm({ options, initialMode }: { options: CreateOptions; initialMode: "easy" | "standard" }) {
  const router = useRouter();
  const [mode, setMode] = useState(initialMode);
  const [engine, setEngine] = useState(RDS_ENGINES[0].id);
  const engineDef = RDS_ENGINES.find((e) => e.id === engine)!;
  const [version, setVersion] = useState(engineDef.versions[0].version);
  const [template, setTemplate] = useState("free");
  const tpl = TEMPLATES.find((t) => t.id === template)!;
  const [identifier, setIdentifier] = useState("database-1");
  const [username, setUsername] = useState("admin");
  const [autoPassword, setAutoPassword] = useState(true);
  const [password, setPassword] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [instanceClass, setInstanceClass] = useState(tpl.cls);
  const [storageGb, setStorageGb] = useState("20");
  const [subnetGroupId, setSubnetGroupId] = useState(options.subnetGroups[0]?.id ?? "");
  const [isPublic, setPublic] = useState(false);
  const [sgIds, setSgIds] = useState<string[]>([]);
  const [az, setAz] = useState("");
  const [dbName, setDbName] = useState("");
  const [paramGroupId, setParamGroupId] = useState("");
  const [optionGroupId, setOptionGroupId] = useState("");
  const [backupRetention, setBackupRetention] = useState(String(tpl.backup));
  const [deletionProtection, setProtection] = useState(tpl.protect);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ password: string; identifier: string } | null>(null);

  const sng = options.subnetGroups.find((s) => s.id === subnetGroupId);
  const family = familyOf(engine, version);
  const sgOptions = options.securityGroups.filter((g) => g.vpcId === sng?.vpcId);
  const pgOptions = options.paramGroups.filter((p) => p.family === family);
  const major = engineDef.versions.find((v) => v.version === version)?.major;
  const ogOptions = options.optionGroups.filter((o) => o.engine === engine && o.major === major);

  const monthly = useMemo(() => {
    const cls = HOURLY_PRICES[`rds:${mode === "easy" ? tpl.cls : instanceClass}`]?.rate ?? 0;
    const storage = (HOURLY_PRICES["rds:storage-gb"]?.rate ?? 0) * Number(storageGb || 20);
    return { instance: cls * 730, storage: storage * 730 };
  }, [mode, tpl.cls, instanceClass, storageGb]);

  function pickTemplate(id: string) {
    const t = TEMPLATES.find((x) => x.id === id)!;
    setTemplate(id);
    setInstanceClass(t.cls);
    setBackupRetention(String(t.backup));
    setProtection(t.protect);
  }

  function pickEngine(id: typeof engine) {
    const e = RDS_ENGINES.find((x) => x.id === id)!;
    setEngine(id);
    setVersion(e.versions[0].version);
    setUsername(id === "postgres" ? "postgres_admin" : "admin");
    setParamGroupId("");
    setOptionGroupId("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!autoPassword && password !== confirmPw) {
      setErrors({ confirmPw: "The passwords don't match." });
      return;
    }
    setBusy(true);
    setError(null);
    const body =
      mode === "easy"
        ? { mode, identifier, engine, engineVersion: version, instanceClass: tpl.cls, masterUsername: username, autoPassword, password, backupRetention: tpl.backup, deletionProtection: tpl.protect }
        : {
            mode, identifier, engine, engineVersion: version, instanceClass, storageGb: Number(storageGb), masterUsername: username, autoPassword, password,
            dbName, subnetGroupId, securityGroupIds: sgIds, public: isPublic, az, paramGroupId, optionGroupId,
            backupRetention: Number(backupRetention), deletionProtection,
          };
    const res = await send("/api/rds/instances", "POST", body);
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.error ?? "Couldn't create the database.");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const pw = (res as Record<string, unknown>).password;
    if (typeof pw === "string") setCreated({ password: pw, identifier });
    else router.push("/console/rds/databases");
  }

  const radioCard = (on: boolean, onClick: () => void, title: string, hint: string, key: string) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`rounded-xl border-2 px-4 py-3 text-left text-sm transition ${on ? "border-link bg-[#f0f7ff]" : "border-line hover:border-[#8c8c94]"}`}
    >
      <span className="flex items-center gap-2 font-bold">
        <span className={`h-3.5 w-3.5 rounded-full border-2 ${on ? "border-link bg-link ring-2 ring-inset ring-white" : "border-[#8c8c94]"}`} />
        {title}
      </span>
      <span className="mt-1 block text-xs text-[#414d5c]">{hint}</span>
    </button>
  );

  const credentials = (
    <>
      <Field label="Master username" hint="1 to 16 letters, numbers and underscores. Starts with a letter." error={errors.masterUsername}>
        <input className={`${field} ${errors.masterUsername ? fieldError : ""}`} value={username} onChange={(e) => setUsername(e.target.value)} />
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={autoPassword} onChange={(e) => setAutoPassword(e.target.checked)} />
        <span><b>Auto generate password</b><span className="block text-xs text-muted">Rivan creates a strong password and shows it to you once.</span></span>
      </label>
      {!autoPassword && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Master password" hint="8 to 41 characters. Not / ' &quot; @ or spaces." error={errors.password}>
            <input type="password" className={`${field} ${errors.password ? fieldError : ""}`} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="Confirm master password" error={errors.confirmPw}>
            <input type="password" className={`${field} ${errors.confirmPw ? fieldError : ""}`} value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} autoComplete="new-password" />
          </Field>
        </div>
      )}
    </>
  );

  return (
    <form onSubmit={submit} className="grid gap-5 px-4 pb-12 pt-4 sm:px-6 xl:grid-cols-[1fr_320px]">
      <div className="min-w-0 space-y-5">
        <h1 className="text-2xl font-bold">Create database</h1>
        <ErrorAlert message={error} />
        {!options.hasNetwork && (
          <ErrorAlert message="You need a VPC with subnets in at least two Availability Zones first. Create one in the VPC console, then come back." />
        )}

        <Section title="Choose a database creation method">
          <div className="grid gap-3 sm:grid-cols-2">
            {radioCard(mode === "standard", () => setMode("standard"), "Standard create", "You set every option, including availability, security, backups and maintenance.", "std")}
            {radioCard(mode === "easy", () => setMode("easy"), "Easy create", "Recommended best-practice settings. You can change most of them after creation.", "easy")}
          </div>
        </Section>

        <Section title="Engine options">
          <div className="grid gap-3 sm:grid-cols-3">
            {RDS_ENGINES.map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => pickEngine(e.id)}
                aria-pressed={engine === e.id}
                className={`flex items-center gap-3 rounded-xl border-2 px-4 py-3 text-left text-sm font-bold ${engine === e.id ? "border-link bg-[#f0f7ff]" : "border-line hover:border-[#8c8c94]"}`}
              >
                <span className="grid h-9 w-9 place-items-center rounded-lg text-xs text-white" style={{ background: e.logo }}>
                  {e.id === "postgres" ? "PG" : e.id === "mariadb" ? "Ma" : "My"}
                </span>
                {e.label}
              </button>
            ))}
          </div>
          <Field label="Engine version">
            <select className={field} value={version} onChange={(e) => setVersion(e.target.value)}>
              {engineDef.versions.map((v) => <option key={v.version} value={v.version}>{engineDef.label} {v.version}</option>)}
            </select>
          </Field>
        </Section>

        <Section title="Templates" hint="Sets sensible defaults for the instance class, backups and deletion protection.">
          <div className="grid gap-3 sm:grid-cols-3">
            {TEMPLATES.map((t) => radioCard(template === t.id, () => pickTemplate(t.id), t.label, t.hint, t.id))}
          </div>
        </Section>

        <Section title="Settings">
          <Field label="DB instance identifier" hint="Unique in this Region. Lowercase letters, numbers and hyphens." error={errors.identifier}>
            <input className={`${field} ${errors.identifier ? fieldError : ""}`} value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
          </Field>
          {credentials}
        </Section>

        {mode === "standard" && (
          <>
            <Section title="Instance configuration">
              <Field label="DB instance class" error={errors.instanceClass}>
                <select className={field} value={instanceClass} onChange={(e) => setInstanceClass(e.target.value)}>
                  {RDS_CLASSES.map((c) => <option key={c.id} value={c.id}>{c.id} ({c.vcpu} vCPUs, {c.memGiB} GiB RAM)</option>)}
                </select>
              </Field>
              <p className="text-xs text-muted">{RDS_CLASSES.find((c) => c.id === instanceClass)?.lab}.</p>
            </Section>
            <Section title="Storage">
              <Field label="Allocated storage (GiB)" hint="20 to 6,144 GiB, General Purpose SSD (gp3). Billed per GiB-month." error={errors.storageGb}>
                <input type="number" className={`${field} ${errors.storageGb ? fieldError : ""}`} value={storageGb} onChange={(e) => setStorageGb(e.target.value)} />
              </Field>
            </Section>
            <Section title="Connectivity">
              <Field label="DB subnet group" hint="Leave empty to create a default one from a VPC with subnets in two Availability Zones." error={errors.subnetGroupId}>
                <select className={field} value={subnetGroupId} onChange={(e) => { setSubnetGroupId(e.target.value); setSgIds([]); setAz(""); }}>
                  <option value="">Create a default subnet group</option>
                  {options.subnetGroups.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </Field>
              <fieldset className="text-sm">
                <legend className="font-bold">Public access</legend>
                <label className="mt-1 flex items-start gap-2">
                  <input type="radio" className="mt-1" checked={isPublic} onChange={() => setPublic(true)} />
                  <span>Yes<span className="block text-xs text-muted">Gets a port on the Rivan server, so tools on your PC can connect.</span></span>
                </label>
                <label className="mt-1 flex items-start gap-2">
                  <input type="radio" className="mt-1" checked={!isPublic} onChange={() => setPublic(false)} />
                  <span>No<span className="block text-xs text-muted">Only reachable from inside Rivan, for example from RivanShell.</span></span>
                </label>
              </fieldset>
              {sng && (
                <>
                  <fieldset className="text-sm">
                    <legend className="font-bold">VPC security groups</legend>
                    <span className="block text-xs text-muted">Empty means the VPC&apos;s default security group.</span>
                    <div className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-[#8c8c94] px-3 py-2">
                      {sgOptions.map((g) => (
                        <label key={g.id} className="flex items-center gap-2 py-0.5">
                          <input type="checkbox" checked={sgIds.includes(g.id)} onChange={(e) => setSgIds(e.target.checked ? [...sgIds, g.id] : sgIds.filter((x) => x !== g.id))} />
                          {g.label}
                        </label>
                      ))}
                      {sgOptions.length === 0 && <p className="text-muted">No security groups in this VPC.</p>}
                    </div>
                  </fieldset>
                  <Field label="Availability Zone">
                    <select className={field} value={az} onChange={(e) => setAz(e.target.value)}>
                      <option value="">No preference</option>
                      {(sng.azs ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
                    </select>
                  </Field>
                </>
              )}
            </Section>
            <Section title="Additional configuration">
              <Field label="Initial database name" hint="Optional. Without one, no database is created inside the instance." error={errors.dbName}>
                <input className={`${field} ${errors.dbName ? fieldError : ""}`} value={dbName} onChange={(e) => setDbName(e.target.value)} placeholder="appdb" />
              </Field>
              <Field label="DB parameter group" error={errors.paramGroupId}>
                <select className={field} value={paramGroupId} onChange={(e) => setParamGroupId(e.target.value)}>
                  <option value="">default.{family}</option>
                  {pgOptions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </Field>
              {engine !== "postgres" && (
                <Field label="Option group">
                  <select className={field} value={optionGroupId} onChange={(e) => setOptionGroupId(e.target.value)}>
                    <option value="">default:{engine}-{major?.replace(".", "-")}</option>
                    {ogOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </Field>
              )}
              <Field label="Backup retention period (days)" hint="0 turns off automated backups. Backups run once a day." error={errors.backupRetention}>
                <input type="number" className={field} value={backupRetention} onChange={(e) => setBackupRetention(e.target.value)} min={0} max={35} />
              </Field>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={deletionProtection} onChange={(e) => setProtection(e.target.checked)} />
                <span><b>Enable deletion protection</b><span className="block text-xs text-muted">The database can&apos;t be deleted until you turn this off.</span></span>
              </label>
            </Section>
          </>
        )}

        {mode === "easy" && (
          <Section title="View default settings for Easy create" hint="You can change these after the database is created.">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              {[
                ["Instance class", `${tpl.cls}`], ["Storage", "20 GiB, gp3"], ["DB subnet group", options.subnetGroups[0]?.label ?? "A new default subnet group"],
                ["Public access", "No"], ["Backup retention", `${tpl.backup} day${tpl.backup === 1 ? "" : "s"}`], ["Deletion protection", tpl.protect ? "On" : "Off"],
                ["Parameter group", `default.${family}`], ["Port", String(engineDef.port)],
              ].map(([k, v]) => (
                <div key={k}><dt className="font-bold text-[#414d5c]">{k}</dt><dd>{v}</dd></div>
              ))}
            </dl>
          </Section>
        )}

        <div className="flex justify-end gap-2">
          <Link href="/console/rds/databases" className={btn}>Cancel</Link>
          <button type="submit" className={btnPrimary} disabled={busy || !options.hasNetwork}>{busy ? "Creating…" : "Create database"}</button>
        </div>
      </div>

      <aside className="h-fit space-y-2 rounded-2xl border border-line bg-white px-5 py-4 text-sm shadow-sm xl:sticky xl:top-20">
        <h2 className="text-lg font-bold">Estimated monthly costs</h2>
        <p className="flex justify-between"><span>DB instance</span><span>${monthly.instance.toFixed(2)} USD</span></p>
        <p className="flex justify-between"><span>Storage</span><span>${monthly.storage.toFixed(2)} USD</span></p>
        <p className="flex justify-between border-t border-line pt-2 font-bold"><span>Total</span><span>${(monthly.instance + monthly.storage).toFixed(2)} USD</span></p>
        <p className="text-xs text-muted">Charged per hour while the instance runs; storage is charged even when it&apos;s stopped. Shown in Cost and usage.</p>
      </aside>

      {created && (
        <Modal
          title="Credentials for your new database"
          onClose={() => router.push("/console/rds/databases")}
          footer={<button className={btnPrimary} onClick={() => router.push("/console/rds/databases")}>Close</button>}
        >
          <p className="text-sm">This is the only time the password is shown. Copy it now and keep it somewhere safe.</p>
          <dl className="mt-4 space-y-3 text-sm">
            <div><dt className="font-bold">DB instance</dt><dd>{created.identifier}</dd></div>
            <div><dt className="font-bold">Master username</dt><dd>{username}</dd></div>
            <div>
              <dt className="font-bold">Master password</dt>
              <dd className="flex items-center gap-2"><code className="rounded bg-[#f3f3f7] px-2 py-1">{created.password}</code><CopyIt value={created.password} /></dd>
            </div>
          </dl>
        </Modal>
      )}
    </form>
  );
}

function CopyIt({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="rounded p-1 hover:bg-black/5" aria-label="Copy password" onClick={() => { copyText(value); setDone(true); }}>
      {done ? <Check size={16} className="text-[#00802f]" /> : <Copy size={16} />}
    </button>
  );
}
