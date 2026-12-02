import "server-only";
import { headers } from "next/headers";
import type { DbRow } from "@/components/rds/DatabaseList";
import { endpointOf, engineLabel, list, recommendationsFor } from "./rds";
import { RDS_SIMULATED } from "./rds-agent";
import { rdsVpcHost } from "./ec2-runtime";
import { getResource, type VpcResource } from "./vpc-store";

/** The host people use to reach public DB instances: RDS_PUBLIC_HOST, or the host in the browser's address bar. */
export async function publicHost() {
  if (process.env.RDS_PUBLIC_HOST) return process.env.RDS_PUBLIC_HOST;
  const h = await headers();
  return (h.get("x-forwarded-host") ?? h.get("host") ?? "localhost").split(",")[0].trim().replace(/:\d+$/, "");
}

export const when = (ms: number) =>
  new Date(ms).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }) + " (UTC)";

export function dbRow(accountUuid: string, r: VpcResource, cpu: number | null = null): DbRow {
  return {
    id: r.id,
    identifier: r.name,
    state: r.state,
    engine: engineLabel(r),
    az: String(r.data.az ?? r.region),
    region: r.region,
    size: String(r.data.instanceClass),
    recommendations: recommendationsFor(accountUuid, r.region).filter((x) => x.id === r.id).length,
    cpu,
    vpcId: r.vpcId,
    deletionProtection: !!r.data.deletionProtection,
    backupRetention: Number(r.data.backupRetention ?? 0),
  };
}

export async function dbDetail(accountUuid: string, r: VpcResource) {
  const d = r.data;
  const endpoint = endpointOf(r, await publicHost());
  const user = String(d.masterUsername);
  const pg = d.engine === "postgres";
  const db = String(d.dbName || (pg ? "postgres" : ""));
  const cmd = (host: string, port: number) =>
    pg ? `psql -h ${host} -p ${port} -U ${user} -d ${db}` : `mysql -h ${host} -P ${port} -u ${user} -p${db ? ` ${db}` : ""}`;
  const connect = [{ label: d.public ? "From your PC or any machine that can reach the Rivan server" : "From RivanShell (open it from the console header)", command: cmd(endpoint.host, endpoint.port) }];
  if (d.public) connect.push({ label: "From RivanShell (private network)", command: cmd(`rivandb-${r.id}`, Number(d.port)) });
  // Instances in the VPC reach it on its private IP, through its security groups and network ACL.
  if (d.privateIp) connect.push({ label: "From an EC2 instance in the same VPC (security groups apply)", command: cmd(rdsVpcHost(r), Number(d.port)) });

  const name = (id: unknown) => {
    const x = id ? getResource(accountUuid, String(id)) : null;
    return x ? `${x.name || x.id}${x.name ? ` (${x.id})` : ""}` : "–";
  };
  const events = list(accountUuid, r.region, "rds-event")
    .filter((e) => e.data.sourceId === r.id)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50)
    .map((e) => ({ time: when(e.createdAt), category: String(e.data.category), message: String(e.data.message) }));
  const snaps = list(accountUuid, r.region, "rds-snapshot")
    .filter((s) => s.data.instanceId === r.id)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((s) => ({
      name: s.name, time: when(s.createdAt), kind: s.data.kind === "system" ? "System" : "Manual",
      size: s.data.simulated ? "Simulated" : `${(Number(s.data.sizeBytes ?? 0) / 1024).toFixed(1)} KiB`,
    }));
  const lastSystem = snaps.find((s) => s.kind === "System");

  return {
    engineLabel: engineLabel(r),
    endpoint,
    connect,
    simulated: RDS_SIMULATED || !!d.simulated,
    tags: (d.tags as { key: string; value: string }[]) ?? [],
    events,
    snapshots: snaps,
    network: [
      ["VPC", name(r.vpcId)],
      ["DB subnet group", name(d.subnetGroupId)],
      ["Availability Zone", String(d.az)],
      ["Subnet", name(d.subnetId)],
      ["Private IP address", d.privateIp ? String(d.privateIp) : "–"],
      ["Endpoint inside the VPC", d.privateIp ? rdsVpcHost(r) : "–"],
      ["Publicly accessible", d.public ? "Yes" : "No"],
      ["VPC security groups", ((d.securityGroupIds as string[]) ?? []).map(name).join("\n") || "–"],
      ["Certificate authority", String(d.ca)],
    ] as [string, string][],
    config: [
      ["DB instance ID", r.name],
      ["Resource ID", r.id],
      ["Engine version", String(d.engineVersion)],
      ["DB name", String(d.dbName || "–")],
      ["Master username", user],
      ["Instance class", String(d.instanceClass)],
      ["Storage", `${String(d.storageGb)} GiB (${String(d.storageType)})`],
      ["Parameter group", `${d.paramGroupId ? name(d.paramGroupId) : `default.${String(d.family)}`} (${d.paramStatus === "pending-reboot" ? "Pending reboot" : "In sync"})`],
      ["Option group", d.optionGroupId ? name(d.optionGroupId) : "–"],
      ["Deletion protection", d.deletionProtection ? "Enabled" : "Disabled"],
      ["Created", when(r.createdAt)],
      ["Restored from", d.restoredFrom ? name(d.restoredFrom) : "–"],
    ] as [string, string][],
    backups: [
      ["Automated backups", Number(d.backupRetention) > 0 ? `Enabled (${String(d.backupRetention)} days)` : "Disabled"],
      ["Latest automated backup", lastSystem?.time ?? "–"],
      ["Backup window", "Once a day, when the console is used"],
      ["Copy tags to snapshots", "Enabled"],
    ] as [string, string][],
  };
}
