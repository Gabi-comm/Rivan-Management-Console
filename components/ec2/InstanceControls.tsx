"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, Info, Terminal, TerminalSquare } from "lucide-react";
import { INSTANCE_TYPES, computeRate, findAmi } from "@/lib/ec2-catalog";
import { validateTags } from "@/lib/ec2-plan";
import type { Ec2LaunchOptions, InstanceStateAction, InstanceView } from "@/lib/ec2-types";
import type { RuntimeView } from "@/lib/ec2-runtime";
import { CopyButton, ErrorAlert, KeyValue, Modal, Toggle, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { DropdownMenu } from "./DropdownMenu";
import { InstanceStateBadge } from "./InstanceStateBadge";
import { dash, formatHourly } from "./format";

const RivanShellDrawer = dynamic(
  () => import("@/components/console/RivanShell").then((m) => m.RivanShellDrawer),
  { ssr: false },
);

type SecurityGroupOption =Ec2LaunchOptions["securityGroups"][number];

type DialogState =
  | { kind: "connect"; instance: InstanceView }
  | { kind: "state"; action: InstanceStateAction; instances: InstanceView[] }
  | { kind: "tags"; instance: InstanceView }
  | { kind: "type"; instance: InstanceView }
  | { kind: "sg"; instance: InstanceView }
  | { kind: "termination"; instance: InstanceView }
  | { kind: "iam-role"; instance: InstanceView }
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
  const [shell, setShell] = useState<{ id: string; user: string } | null>(null);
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
          {
            id: "iam-role",
            label: "Modify IAM role",
            disabled: !canChangeSg,
            dividerBefore: true,
            onSelect: () => single && setDialog({ kind: "iam-role", instance: single }),
          },
        ]}
      />

      {dialog?.kind === "connect" && (
        <ConnectModal
          instance={dialog.instance}
          onClose={() => setDialog(null)}
          onInstanceConnect={(target) => {
            setDialog(null);
            setShell(target);
          }}
        />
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
      {dialog?.kind === "iam-role" && (
        <ModifyIamRoleModal instance={dialog.instance} onClose={() => setDialog(null)} />
      )}
      {shell && (
        <RivanShellDrawer region={region} instance={shell} onClose={() => setShell(null)} />
      )}
    </>
  );
}

/* ---------------- Connect modal ---------------- */

type ConnectTab = "instance-connect" | "ssh" | "rdp";

function CommandLine({ value }: { value: string }) {
  return (
    <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-[#0f141a] px-3 py-2 font-mono text-xs text-[#f3f4f6]">
      <code className="min-w-0 overflow-x-auto whitespace-pre">{value}</code>
      <span className="shrink-0 rounded bg-white px-2 py-0.5 text-[#0f141a]">
        <CopyButton value={value} label="Copy" />
      </span>
    </div>
  );
}

function Notice({ tone, title, children }: { tone: "info" | "warn"; title: string; children: ReactNode }) {
  const warn = tone === "warn";
  return (
    <div
      className={`mt-4 flex items-start gap-2.5 rounded-xl border p-4 text-sm ${
        warn ? "border-[#d4a017] bg-[#fffce9] text-[#7a5b00]" : "border-link/40 bg-[#f0f7ff] text-[#0f141a]"
      }`}
    >
      {warn ? (
        <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden />
      ) : (
        <Info size={18} className="mt-0.5 shrink-0 text-link" aria-hidden />
      )}
      <div className="min-w-0 space-y-1.5">
        <p className="font-bold">{title}</p>
        <div className={warn ? "" : "text-[#414d5c]"}>{children}</div>
      </div>
    </div>
  );
}

const RUNTIME_STATE_LABEL: Record<string, string> = {
  creating: "Booting",
  modifying: "Applying changes",
  running: "Running",
  stopped: "Stopped",
  failed: "Failed",
  deleted: "Not found",
  unreachable: "EC2 agent unreachable",
};

function ConnectModal({
  instance,
  onClose,
  onInstanceConnect,
}: {
  instance: InstanceView;
  onClose: () => void;
  onInstanceConnect: (target: { id: string; user: string }) => void;
}) {
  const isWindows = instance.platform === "Windows";
  const [tab, setTab] = useState<ConnectTab>(isWindows ? "rdp" : "instance-connect");
  const [runtime, setRuntime] = useState<RuntimeView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/ec2/instances/${instance.id}`, { cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { runtime?: RuntimeView; error?: string };
        if (!live) return;
        if (!res.ok || !body.runtime) setLoadError(body.error ?? "Couldn't check the instance.");
        else setRuntime(body.runtime);
      })
      .catch(() => {
        if (live) setLoadError("Couldn't check the instance.");
      });
    return () => {
      live = false;
    };
  }, [instance.id]);

  const container = runtime?.mode === "container" ? runtime : null;
  const simulated = runtime?.mode === "simulated";
  const keyFile = instance.keyName ? `${instance.keyName}.pem` : "";
  const chmodCmd = `chmod 400 "${keyFile}"`;
  const sshHost = container ? (container.sshHost ?? "<rivan-vm-ip>") : (instance.publicDns ?? instance.publicIp ?? "");
  const sshCmd = container
    ? `ssh -i "${keyFile}" ${instance.defaultUser}@${sshHost} -p ${container.sshPort ?? 22}`
    : `ssh -i "${keyFile}" ${instance.defaultUser}@${sshHost}`;
  const privateCmd = `ssh -i "${keyFile}" ${instance.defaultUser}@${instance.privateDns}`;
  const tabs: { id: ConnectTab; label: string }[] = isWindows
    ? [{ id: "rdp", label: "RDP client" }]
    : [
        { id: "instance-connect", label: "EC2 Instance Connect" },
        { id: "ssh", label: "SSH client" },
      ];
  const stateColor =
    container?.state === "running"
      ? "text-[#037f0c]"
      : container?.state === "failed" || container?.state === "unreachable"
        ? "text-[#db0000]"
        : "text-[#7a5b00]";

  return (
    <Modal
      title={`Connect to instance ${instance.id}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          {tab === "instance-connect" && (
            <button
              type="button"
              className={btnPrimary}
              disabled={!container || container.state !== "running"}
              onClick={() => onInstanceConnect({ id: instance.id, user: instance.defaultUser })}
            >
              <TerminalSquare size={15} aria-hidden /> Connect
            </button>
          )}
        </>
      }
    >
      <div role="tablist" aria-label="Connection method" className="mb-4 flex gap-1 border-b border-line">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-bold ${
              tab === t.id ? "border-link text-link" : "border-transparent text-[#414d5c] hover:text-[#0f141a]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="grid gap-4 rounded-xl border border-line bg-[#f9f9fa] p-3 sm:grid-cols-3">
        <KeyValue label="Instance ID">{instance.id}</KeyValue>
        <KeyValue label="Public IPv4 address">{instance.publicIp ?? dash}</KeyValue>
        <KeyValue label="User name">{instance.defaultUser}</KeyValue>
      </div>

      {loadError && (
        <div className="mt-4">
          <ErrorAlert message={loadError} />
        </div>
      )}
      {!runtime && !loadError && <p className="mt-4 text-sm text-muted">Checking the instance&hellip;</p>}

      {simulated && (
        <Notice tone="info" title="Lab simulation">
          {isWindows
            ? "Windows instances are simulated in this lab: no machine is started and RDP clients will not connect. The details below show the real-world workflow."
            : "No EC2 agent is configured on this Rivan Console (EC2_AGENT_URL is not set), so this instance is simulated and SSH clients will not connect. See INSTALL.md to run instances as containers."}
        </Notice>
      )}

      {container && (
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
          <span>
            <b className="text-[#414d5c]">Instance runtime:</b>{" "}
            <span className={stateColor}>{RUNTIME_STATE_LABEL[container.state] ?? container.state}</span>
          </span>
          {container.ports.length > 0 && (
            <span className="text-[#414d5c]">
              <b>Published ports:</b>{" "}
              <span className="font-mono text-xs">
                {container.ports.map((p) => `${p.port} → ${p.hostPort}`).join(", ")}
              </span>
            </span>
          )}
          {container.state === "running" && container.network && container.network !== "stopped" && (
            <span className="text-[#414d5c]">
              <b>VPC rules:</b>{" "}
              <span className={container.network === "applied" ? "text-[#037f0c]" : container.network === "failed" ? "text-[#db0000]" : "text-[#7a5b00]"}>
                {container.network === "applied" ? "In force" : container.network === "failed" ? "Failed" : "Applying"}
              </span>
            </span>
          )}
          {container.message && (container.state !== "running" || container.network === "failed") && (
            <p className="w-full text-xs text-[#db0000]">{container.message}</p>
          )}
        </div>
      )}

      {tab === "instance-connect" && container && (
        <div className="mt-4 space-y-2 text-sm text-[#414d5c]">
          <p>
            EC2 Instance Connect opens a browser terminal on the instance as{" "}
            <b className="font-mono text-[#0f141a]">{instance.defaultUser}</b> (with sudo). No key pair or open port is
            needed.
          </p>
          {instance.iamRole ? (
            <p>
              The instance role <b className="text-[#0f141a]">{instance.iamRole}</b> is served by the instance metadata
              service, so <code className="font-mono text-xs">aws sts get-caller-identity</code> on the instance uses it.
            </p>
          ) : (
            <p>No IAM role is attached. Use Actions &rarr; Modify IAM role to give the instance AWS credentials.</p>
          )}
          {container.state !== "running" && (
            <p className="text-[#7a5b00]">Connect is available once the instance runtime is running.</p>
          )}
        </div>
      )}

      {tab === "ssh" &&
        runtime &&
        (!instance.keyName ? (
          <Notice tone="warn" title="No key pair associated with this instance">
            This instance was launched without a key pair, so key-based SSH login is not configured. Use EC2 Instance
            Connect, or launch a new instance with a key pair.
          </Notice>
        ) : (
          <div className="mt-4 space-y-3 text-sm">
            {container && !instance.publicIp && (
              <Notice tone="info" title="No public IPv4 address assigned">
                <p>
                  No port is published on the Rivan VM, so the instance is reachable only from inside the VPC. Connect
                  from RivanShell (or another instance) with its private DNS name:
                </p>
                <CommandLine value={privateCmd} />
              </Notice>
            )}
            {container && instance.publicIp && container.sshBlockers.length > 0 && (
              <Notice tone="warn" title="The VPC blocks SSH from outside">
                <ul className="list-disc space-y-1 pl-4">
                  {container.sshBlockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {container && instance.publicIp && !container.sshPort && (
              <Notice tone="warn" title="Port 22 isn't open">
                Add an inbound rule for SSH (TCP 22) to one of the instance&apos;s security groups. The port is
                published a few seconds later.
              </Notice>
            )}
            {(!container || (instance.publicIp && container.sshPort)) && (
              <>
                <p className="text-[#414d5c]">
                  {container
                    ? "Open an SSH client (ssh, SecureCRT, PuTTY). The instance's port 22 is published on the Rivan VM at the port below."
                    : "Open an SSH client and make sure your security group allows inbound TCP port 22."}
                </p>
                {container && (
                  <div className="grid gap-4 rounded-xl border border-line p-3 sm:grid-cols-3">
                    <KeyValue label="Hostname">
                      <code className="font-mono text-xs">{sshHost}</code>
                    </KeyValue>
                    <KeyValue label="Port">
                      <code className="font-mono text-xs">{container.sshPort}</code>
                    </KeyValue>
                    <KeyValue label="Authentication">Public key ({keyFile})</KeyValue>
                  </div>
                )}
                <ol className="list-decimal space-y-3 pl-5">
                  <li>
                    Locate your private key file{" "}
                    <code className="rounded bg-[#f3f3f7] px-1.5 py-0.5 font-mono text-xs">{keyFile}</code>.
                  </li>
                  <li>
                    Run this command so your key is not publicly viewable:
                    <CommandLine value={chmodCmd} />
                  </li>
                  <li>
                    {container ? "Connect to your instance:" : "Connect to your instance using its Public DNS:"}
                    <CommandLine value={sshCmd} />
                  </li>
                </ol>
                {container && !container.sshHost && (
                  <p className="text-xs text-muted">
                    Replace <code className="font-mono">&lt;rivan-vm-ip&gt;</code> with the Rivan VM&apos;s address
                    (set EC2_PUBLIC_HOST to show it here).
                  </p>
                )}
                {container && (
                  <p className="text-xs text-muted">
                    From RivanShell you can also use the private DNS name:{" "}
                    <code className="break-all font-mono">{privateCmd}</code>
                  </p>
                )}
              </>
            )}
          </div>
        ))}

      {tab === "rdp" &&
        (!instance.publicIp ? (
          <Notice tone="info" title="No public IPv4 address assigned">
            This instance does not have a public IPv4 address, so it is reachable only from inside VPC{" "}
            <b>{instance.vpcId}</b>.
          </Notice>
        ) : (
          <div className="mt-4 space-y-3 text-sm">
            <p className="text-[#414d5c]">
              Connect to a Windows instance using a Remote Desktop Protocol (RDP) client with inbound TCP port 3389
              allowed in your security group.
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
        ))}
    </Modal>
  );
}

/* ---------------- Modify IAM role modal ---------------- */

type ProfileOption = { name: string; arn: string; roles: string[] };

function ModifyIamRoleModal({ instance, onClose }: { instance: InstanceView; onClose: () => void }) {
  const router = useRouter();
  const [profiles, setProfiles] = useState<ProfileOption[] | null>(null);
  const [choice, setChoice] = useState(instance.iamInstanceProfile ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/iam/instance-profiles", { cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { profiles?: ProfileOption[]; error?: string };
        if (!live) return;
        if (!res.ok) setError(body.error ?? "Couldn't load instance profiles.");
        setProfiles(body.profiles ?? []);
      })
      .catch(() => {
        if (!live) return;
        setError("Couldn't load instance profiles.");
        setProfiles([]);
      });
    return () => {
      live = false;
    };
  }, []);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await send(`/api/ec2/instances/${instance.id}`, "PATCH", {
      op: "iam-role",
      instanceProfile: choice || null,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update the IAM role.");
      return;
    }
    router.refresh();
    onClose();
  }

  const selected = profiles?.find((p) => p.name === choice);

  return (
    <Modal
      title="Modify IAM role"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || profiles === null || choice === (instance.iamInstanceProfile ?? "")}
            onClick={save}
          >
            {busy ? "Updating…" : "Update IAM role"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Attach an IAM role to <b className="font-mono">{instance.id}</b>. Applications on the instance get the
        role&apos;s temporary credentials from the instance metadata service. The role must trust{" "}
        <code className="font-mono text-xs">ec2.amazonaws.com</code>.
      </p>
      <label className="mt-4 block text-sm">
        <span className="font-bold">IAM role</span>
        <select
          className={`${field} mt-1`}
          value={choice}
          disabled={profiles === null}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="">{profiles === null ? "Loading…" : "No IAM role"}</option>
          {profiles?.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
              {p.roles[0] && p.roles[0] !== p.name ? ` (role ${p.roles[0]})` : ""}
              {p.roles.length === 0 ? " (no role)" : ""}
            </option>
          ))}
        </select>
      </label>
      {selected && selected.roles.length === 0 && (
        <p className="mt-2 text-xs text-[#7a5b00]">
          This instance profile has no role, so the instance gets no credentials.
        </p>
      )}
      <p className="mt-3 text-xs text-muted">
        Instance profiles are created with EC2 roles.{" "}
        <Link href="/console/iam/roles/create" className="text-link hover:underline">
          Create a new IAM role
        </Link>
      </p>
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
