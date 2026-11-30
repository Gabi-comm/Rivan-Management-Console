"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { AlertTriangle, Info, Terminal } from "lucide-react";
import { INSTANCE_TYPES, computeRate, findAmi } from "@/lib/ec2-catalog";
import { validateTags } from "@/lib/ec2-plan";
import type { Ec2LaunchOptions, InstanceStateAction, InstanceView } from "@/lib/ec2-types";
import { CopyButton, ErrorAlert, KeyValue, Modal, Toggle, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { DropdownMenu } from "./DropdownMenu";
import { InstanceStateBadge } from "./InstanceStateBadge";
import { dash, formatHourly } from "./format";

type SecurityGroupOption = Ec2LaunchOptions["securityGroups"][number];

type DialogState =
  | { kind: "connect"; instance: InstanceView }
  | { kind: "state"; action: InstanceStateAction; instances: InstanceView[] }
  | { kind: "tags"; instance: InstanceView }
  | { kind: "type"; instance: InstanceView }
  | { kind: "sg"; instance: InstanceView }
  | { kind: "termination"; instance: InstanceView }
  | null;

export function InstanceControls({
  selected,
  securityGroups,
  region,
  onActionDone,
}: {
  selected: InstanceView[];
  securityGroups: SecurityGroupOption[];
  region: string;
  onActionDone?: () => void;
}) {
  const [dialog, setDialog] = useState<DialogState>(null);
  const single = selected.length === 1 ? selected[0] : null;
  const hasSelection = selected.length > 0;

  const canConnect = !!single && single.state === "running";
  const canStop =
    hasSelection && selected.every((i) => i.state === "running" || i.state === "pending");
  const canStart = hasSelection && selected.every((i) => i.state === "stopped");
  const canReboot = hasSelection && selected.every((i) => i.state === "running");
  const canTerminate =
    hasSelection && selected.every((i) => i.state !== "terminated" && i.state !== "shutting-down");

  const canTags = !!single;
  const canChangeType = !!single && single.state === "stopped";
  const canChangeSg = !!single && single.state !== "terminated";
  const canTerminationProtection = !!single && single.state !== "terminated";

  return (
    <>
      <button
        type="button"
        className={btn}
        disabled={!canConnect}
        onClick={() => single && setDialog({ kind: "connect", instance: single })}
      >
        <Terminal size={15} aria-hidden /> Connect
      </button>

      <DropdownMenu
        label="Instance state"
        widthClass="w-56"
        footerHint={!hasSelection ? "Select at least one instance." : undefined}
        items={[
          {
            id: "stop",
            label: "Stop instance",
            disabled: !canStop,
            onSelect: () => setDialog({ kind: "state", action: "stop", instances: selected }),
          },
          {
            id: "start",
            label: "Start instance",
            disabled: !canStart,
            onSelect: () => setDialog({ kind: "state", action: "start", instances: selected }),
          },
          {
            id: "reboot",
            label: "Reboot instance",
            disabled: !canReboot,
            onSelect: () => setDialog({ kind: "state", action: "reboot", instances: selected }),
          },
          {
            id: "terminate",
            label: "Terminate (delete) instance",
            disabled: !canTerminate,
            dividerBefore: true,
            danger: true,
            onSelect: () => setDialog({ kind: "state", action: "terminate", instances: selected }),
          },
        ]}
      />

      <DropdownMenu
        label="Actions"
        widthClass="w-64"
        footerHint={!single ? "Select a single instance." : undefined}
        items={[
          {
            id: "tags",
            label: "Manage tags",
            disabled: !canTags,
            onSelect: () => single && setDialog({ kind: "tags", instance: single }),
          },
          {
            id: "instance-type",
            label: "Change instance type",
            disabled: !canChangeType,
            onSelect: () => single && setDialog({ kind: "type", instance: single }),
          },
          {
            id: "security-groups",
            label: "Change security groups",
            disabled: !canChangeSg,
            onSelect: () => single && setDialog({ kind: "sg", instance: single }),
          },
          {
            id: "termination-protection",
            label: "Change termination protection",
            disabled: !canTerminationProtection,
            onSelect: () => single && setDialog({ kind: "termination", instance: single }),
          },
        ]}
      />

      {dialog?.kind === "connect" && (
        <ConnectModal instance={dialog.instance} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "state" && (
        <StateActionModal
          action={dialog.action}
          instances={dialog.instances}
          onClose={() => setDialog(null)}
          onDone={onActionDone}
        />
      )}
      {dialog?.kind === "tags" && (
        <ManageInstanceTagsModal instance={dialog.instance} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "type" && (
        <ChangeInstanceTypeModal instance={dialog.instance} region={region} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "sg" && (
        <ChangeSecurityGroupsModal
          instance={dialog.instance}
          securityGroups={securityGroups}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "termination" && (
        <TerminationProtectionModal instance={dialog.instance} onClose={() => setDialog(null)} />
      )}
    </>
  );
}

/* ---------------- Connect modal ---------------- */

function ConnectModal({ instance, onClose }: { instance: InstanceView; onClose: () => void }) {
  const isWindows = instance.platform === "Windows";
  const keyFile = instance.keyName ? `${instance.keyName}.pem` : "";
  const sshHost = instance.publicDns ?? instance.publicIp ?? "";
  const chmodCmd = `chmod 400 "${keyFile}"`;
  const sshCmd = `ssh -i "${keyFile}" ${instance.defaultUser}@${sshHost}`;

  return (
    <Modal
      title={`Connect to instance ${instance.id}`}
      onClose={onClose}
      wide
      footer={
        <button type="button" className={btnPrimary} onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2.5 text-xs text-[#414d5c]">
        <Info size={16} className="mt-0.5 shrink-0 text-link" aria-hidden />
        <span>
          <b className="text-[#0f141a]">Lab simulation:</b> EC2 instances in this lab are simulated—no virtual machine is started, public DNS names do not resolve, and SSH/RDP clients will not connect. The details and commands below show the real-world workflow.
        </span>
      </div>

      <div className="grid gap-4 rounded-xl border border-line bg-[#f9f9fa] p-3 sm:grid-cols-3">
        <KeyValue label="Instance ID">{instance.id}</KeyValue>
        <KeyValue label="Public IPv4 address">{instance.publicIp ?? dash}</KeyValue>
        <KeyValue label="User name">{instance.defaultUser}</KeyValue>
      </div>

      {!instance.publicIp ? (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-link/40 bg-[#f0f7ff] p-4 text-sm text-[#0f141a]">
          <Info size={18} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <div className="space-y-1.5">
            <p className="font-bold">No public IPv4 address assigned</p>
            <p className="text-[#414d5c]">
              This instance does not have a public IPv4 address, so it is reachable only from inside the VPC (for example, through a bastion host or VPN connected to <b>{instance.vpcId}</b>).
            </p>
            <p className="text-xs text-[#414d5c]">
              Private IPv4: <code className="font-mono">{instance.privateIp}</code> · Private DNS:{" "}
              <code className="font-mono break-all">{instance.privateDns}</code>
            </p>
          </div>
        </div>
      ) : isWindows ? (
        <div className="mt-4 space-y-3 text-sm">
          <p className="text-[#414d5c]">
            Connect to a Windows instance using a Remote Desktop Protocol (RDP) client with inbound TCP port 3389 allowed in your security group.
          </p>
          <div className="space-y-2 rounded-xl border border-line p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <KeyValue label="Public IP / RDP target">
                <code className="font-mono">{instance.publicIp}</code>
              </KeyValue>
              <CopyButton value={instance.publicIp} label="Copy IP" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
              <KeyValue label="User name">
                <code className="font-mono">{instance.defaultUser}</code>
              </KeyValue>
              <CopyButton value={instance.defaultUser} label="Copy user" />
            </div>
          </div>
        </div>
      ) : !instance.keyName ? (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#d4a017] bg-[#fffce9] p-4 text-sm text-[#7a5b00]">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden />
          <div>
            <p className="font-bold">No key pair associated with this instance</p>
            <p className="mt-1">
              This instance was launched without a key pair, so key-based SSH login is not configured. Launch a new instance with a key pair to connect over SSH.
            </p>
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-3 text-sm">
          <p className="text-[#414d5c]">
            Open an SSH client and make sure your security group allows inbound TCP port 22.
          </p>
          <ol className="list-decimal space-y-3 pl-5">
            <li>
              Locate your private key file <code className="rounded bg-[#f3f3f7] px-1.5 py-0.5 font-mono text-xs">{keyFile}</code>.
            </li>
            <li>
              Run this command so your key is not publicly viewable:
              <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-[#0f141a] px-3 py-2 font-mono text-xs text-[#f3f4f6]">
                <code className="min-w-0 overflow-x-auto">{chmodCmd}</code>
                <span className="shrink-0 rounded bg-white px-2 py-0.5 text-[#0f141a]">
                  <CopyButton value={chmodCmd} label="Copy" />
                </span>
              </div>
            </li>
            <li>
              Connect to your instance using its Public DNS:
              <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-[#0f141a] px-3 py-2 font-mono text-xs text-[#f3f4f6]">
                <code className="min-w-0 overflow-x-auto">{sshCmd}</code>
                <span className="shrink-0 rounded bg-white px-2 py-0.5 text-[#0f141a]">
                  <CopyButton value={sshCmd} label="Copy" />
                </span>
              </div>
            </li>
          </ol>
        </div>
      )}
    </Modal>
  );
}

/* ---------------- State action confirmation modal ---------------- */

const STATE_COPY: Record<
  InstanceStateAction,
  { title: string; button: string; description: string }
> = {
  stop: {
    title: "Stop instance",
    button: "Stop",
    description:
      "Stopping an instance releases any auto-assigned public IPv4 address. A new public IPv4 address will be assigned when you start it again. EBS volumes remain billed.",
  },
  start: {
    title: "Start instance",
    button: "Start",
    description:
      "Starting an instance resumes hourly compute billing and assigns a new public IPv4 address if auto-assign is enabled.",
  },
  reboot: {
    title: "Reboot instance",
    button: "Reboot",
    description:
      "Rebooting keeps the instance running with the same private and public IPv4 addresses.",
  },
  terminate: {
    title: "Terminate (delete) instance",
    button: "Terminate (delete)",
    description:
      "Terminated instances are permanently deleted and cannot be restarted. They remain listed for about an hour.",
  },
};

function StateActionModal({
  action,
  instances,
  onClose,
  onDone,
}: {
  action: InstanceStateAction;
  instances: InstanceView[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = STATE_COPY[action];
  const deleteVolumes =
    action === "terminate"
      ? instances.filter((i) => i.rootVolume?.deleteOnTermination).map((i) => ({
          instanceId: i.id,
          volId: i.rootVolume!.id,
          sizeGiB: i.rootVolume!.sizeGiB,
          type: i.rootVolume!.type,
        }))
      : [];
  const protectedInstances =
    action === "terminate" ? instances.filter((i) => i.terminationProtection) : [];
  const blockedByProtection = protectedInstances.length > 0;

  async function confirm() {
    if (blockedByProtection) return;
    setBusy(true);
    setError(null);
    const res = await send("/api/ec2/instances", "PATCH", {
      action,
      ids: instances.map((i) => i.id),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? `Couldn't ${action} the selected instance(s).`);
      return;
    }
    router.refresh();
    onDone?.();
    onClose();
  }

  return (
    <Modal
      title={`${copy.title}${instances.length > 1 ? `s (${instances.length})` : ""}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || blockedByProtection}
            onClick={confirm}
          >
            {busy ? "Working…" : copy.button}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">{copy.description}</p>

      <div className="mt-3 rounded-xl border border-line bg-[#f9f9fa] px-3 py-2">
        <p className="text-xs font-bold uppercase tracking-wide text-muted">
          Selected instances ({instances.length})
        </p>
        <ul className="mt-1.5 max-h-40 divide-y divide-line overflow-y-auto text-sm">
          {instances.map((inst) => (
            <li key={inst.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span className="font-mono text-xs">
                <b>{inst.id}</b>
                {inst.name && <span className="font-sans text-[#414d5c]"> ({inst.name})</span>}
              </span>
              <InstanceStateBadge state={inst.state} />
            </li>
          ))}
        </ul>
      </div>

      {deleteVolumes.length > 0 && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-xs text-[#7a5b00]">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <div>
            <p className="font-bold">Root volumes set to delete on termination will be permanently deleted:</p>
            <ul className="mt-1 list-disc pl-4">
              {deleteVolumes.map((v) => (
                <li key={v.volId}>
                  <span className="font-mono">{v.volId}</span> ({v.sizeGiB} GiB {v.type}, attached to{" "}
                  <span className="font-mono">{v.instanceId}</span>)
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {protectedInstances.length > 0 && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#db0000]/40 bg-[#fff7f7] p-3 text-xs text-[#db0000]">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            Termination protection is enabled on{" "}
            {protectedInstances.map((i) => i.id).join(", ")}. Disable termination protection under Actions before terminating.
          </span>
        </div>
      )}
    </Modal>
  );
}

/* ---------------- Manage tags modal ---------------- */

export function ManageInstanceTagsModal({
  instance,
  onClose,
}: {
  instance: InstanceView;
  onClose: () => void;
}) {
  const router = useRouter();
  const [tags, setTags] = useState(() => instance.tags.map((t) => ({ ...t })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function save() {
    const localErrors = validateTags(tags);
    if (Object.keys(localErrors).length) {
      setErrors(localErrors);
      return;
    }
    setBusy(true);
    setErrors({});
    const res = await send(`/api/ec2/instances/${instance.id}`, "PATCH", {
      op: "tags",
      tags,
    });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? { form: res.error ?? "Couldn't save tags." });
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Manage tags"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <ErrorAlert message={errors.form ?? errors.tags} />
      <p className="text-sm text-muted">
        A tag is a label of a key and an optional value. The <b>Name</b> tag sets the display name for {instance.id}.
      </p>
      <div className="mt-3 space-y-2">
        {tags.map((t, i) => (
          <div key={i}>
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label={`Tag ${i + 1} key`}
                className={`${field} min-w-0 flex-1 ${errors[`tag${i}`] ? fieldError : ""}`}
                value={t.key}
                placeholder="Key"
                onChange={(e) =>
                  setTags((ts) => ts.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
                }
              />
              <input
                aria-label={`Tag ${i + 1} value`}
                className={`${field} min-w-0 flex-1`}
                value={t.value}
                placeholder="Value - optional"
                onChange={(e) =>
                  setTags((ts) => ts.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
                }
              />
              <button
                type="button"
                className={btn}
                onClick={() => setTags((ts) => ts.filter((_, j) => j !== i))}
              >
                Remove
              </button>
            </div>
            {errors[`tag${i}`] && <p className="mt-1 text-xs text-[#db0000]">{errors[`tag${i}`]}</p>}
          </div>
        ))}
      </div>
      <button
        type="button"
        className={`${btn} mt-3`}
        disabled={tags.length >= 50}
        onClick={() => setTags((ts) => [...ts, { key: "", value: "" }])}
      >
        Add new tag
      </button>
      <p className="mt-1 text-xs text-muted">You can add {50 - tags.length} more tags.</p>
    </Modal>
  );
}

/* ---------------- Change instance type modal ---------------- */

function ChangeInstanceTypeModal({
  instance,
  region,
  onClose,
}: {
  instance: InstanceView;
  region: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [instanceType, setInstanceType] = useState(instance.instanceType);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ami = findAmi(instance.amiId);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await send(`/api/ec2/instances/${instance.id}`, "PATCH", {
      op: "instance-type",
      instanceType,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't change instance type.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Change instance type"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Apply"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <KeyValue label="Instance ID">
        {instance.id}
        {instance.name && ` (${instance.name})`}
      </KeyValue>
      <label className="mt-4 block text-sm">
        <span className="font-bold">New instance type</span>
        <select
          className={`${field} mt-1`}
          value={instanceType}
          onChange={(e) => setInstanceType(e.target.value)}
        >
          {INSTANCE_TYPES.map((t) => {
            const rate = computeRate(t.name, ami, region);
            return (
              <option key={t.name} value={t.name}>
                {t.name} — {t.vcpu} vCPU, {t.memoryGiB} GiB — {formatHourly(rate)}
                {t.freeTier ? " (Free tier eligible)" : ""}
              </option>
            );
          })}
        </select>
      </label>
    </Modal>
  );
}

/* ---------------- Change security groups modal ---------------- */

function ChangeSecurityGroupsModal({
  instance,
  securityGroups,
  onClose,
}: {
  instance: InstanceView;
  securityGroups: SecurityGroupOption[];
  onClose: () => void;
}) {
  const router = useRouter();
  const vpcGroups = securityGroups.filter((g) => g.vpcId === instance.vpcId);
  const [selected, setSelected] = useState<string[]>(() => instance.securityGroups.map((g) => g.id));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function toggle(id: string) {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length < 5 ? [...prev, id] : prev,
    );
  }

  async function save() {
    if (selected.length < 1 || selected.length > 5) {
      setError("Choose between 1 and 5 security groups.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await send(`/api/ec2/instances/${instance.id}`, "PATCH", {
      op: "security-groups",
      securityGroupIds: selected,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update security groups.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Change security groups"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || selected.length < 1 || selected.length > 5}
            onClick={save}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Select 1 to 5 security groups in VPC <b className="font-mono">{instance.vpcId}</b> ({selected.length}/5 selected).
      </p>
      <fieldset className="mt-3">
        <legend className="sr-only">Security groups in VPC {instance.vpcId}</legend>
        <div className="max-h-60 space-y-1.5 overflow-y-auto rounded-lg border border-[#8c8c94] p-3 text-sm">
          {vpcGroups.length === 0 ? (
            <p className="text-muted">No security groups found in this VPC.</p>
          ) : (
            vpcGroups.map((g) => {
              const checked = selected.includes(g.id);
              const atLimit = !checked && selected.length >= 5;
              return (
                <label
                  key={g.id}
                  className={`flex items-start gap-2 rounded px-1 py-0.5 ${
                    atLimit ? "text-muted" : "cursor-pointer hover:bg-[#f9f9fa]"
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={checked}
                    disabled={atLimit}
                    onChange={() => toggle(g.id)}
                  />
                  <span className="min-w-0">
                    <span className="font-semibold">{g.name}</span>{" "}
                    <span className="font-mono text-xs text-muted">({g.id})</span>
                    {g.description && (
                      <span className="block text-xs text-muted">{g.description}</span>
                    )}
                  </span>
                </label>
              );
            })
          )}
        </div>
      </fieldset>
    </Modal>
  );
}

/* ---------------- Change termination protection modal ---------------- */

function TerminationProtectionModal({
  instance,
  onClose,
}: {
  instance: InstanceView;
  onClose: () => void;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(instance.terminationProtection);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await send(`/api/ec2/instances/${instance.id}`, "PATCH", {
      op: "termination-protection",
      enabled,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update termination protection.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Change termination protection"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        When enabled, termination protection prevents accidental termination of{" "}
        <b className="font-mono">{instance.id}</b> from the console or API.
      </p>
      <div className="mt-4">
        <Toggle
          checked={enabled}
          onChange={setEnabled}
          label={enabled ? "Termination protection enabled" : "Termination protection disabled"}
        />
      </div>
    </Modal>
  );
}
