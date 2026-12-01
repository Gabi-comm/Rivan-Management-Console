"use client";

import Link from "next/link";
import { useState } from "react";
import type { InstanceView } from "@/lib/ec2-types";
import { CopyButton, KeyValue, Panel, Tabs } from "@/components/vpc/ui";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { btn } from "@/components/vpc/styles";
import { InstanceStateBadge } from "./InstanceStateBadge";
import { ManageInstanceTagsModal } from "./InstanceControls";
import { dash, formatHourly, when } from "./format";

const TABS = [
  { id: "details", label: "Details" },
  { id: "security", label: "Security" },
  { id: "networking", label: "Networking" },
  { id: "storage", label: "Storage" },
  { id: "tags", label: "Tags" },
];

export function InstanceDetails({ instance }: { instance: InstanceView }) {
  const [tab, setTab] = useState("details");

  return (
    <div>
      <Tabs tabs={TABS} active={tab} onChange={setTab} />
      <div className="mt-4">
        {tab === "details" && <DetailsTab instance={instance} />}
        {tab === "security" && <SecurityTab instance={instance} />}
        {tab === "networking" && <NetworkingTab instance={instance} />}
        {tab === "storage" && <StorageTab instance={instance} />}
        {tab === "tags" && <TagsTab instance={instance} />}
      </div>
    </div>
  );
}

const linkCls = "text-[#0f141a] underline decoration-1 underline-offset-2 hover:text-link";

function DetailsTab({ instance }: { instance: InstanceView }) {
  return (
    <div className="space-y-4">
      <Panel title="Instance summary">
        <div className="grid gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
          <div className="space-y-4 xl:pr-5">
            <KeyValue label="Instance ID">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <CopyButton value={instance.id} label="" />
                {instance.id}
              </span>
            </KeyValue>
            <KeyValue label="Public IPv4 address">
              {instance.publicIp ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                  <CopyButton value={instance.publicIp} label="" />
                  {instance.publicIp}
                </span>
              ) : (
                dash
              )}
            </KeyValue>
            <KeyValue label="Elastic IP address">
              {instance.elasticIpId ? (
                <Link href="/console/ec2/elastic-ips" className={linkCls}>
                  {instance.publicIp} ({instance.elasticIpId})
                </Link>
              ) : (
                dash
              )}
            </KeyValue>
            <KeyValue label="Private IPv4 address">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <CopyButton value={instance.privateIp} label="" />
                {instance.privateIp}
              </span>
            </KeyValue>
            <KeyValue label="Instance state">
              <InstanceStateBadge state={instance.state} />
            </KeyValue>
            <KeyValue label="State transition reason">{instance.stateReason || dash}</KeyValue>
            <KeyValue label="VPC ID">
              <Link href={`/console/vpc/vpcs/${instance.vpcId}`} className={linkCls}>
                {instance.vpcId}
                {instance.vpcName ? ` (${instance.vpcName})` : ""}
              </Link>
            </KeyValue>
            <KeyValue label="Subnet ID">
              <Link href={`/console/vpc/subnets?vpc=${instance.vpcId}`} className={linkCls}>
                {instance.subnetId}
                {instance.subnetName ? ` (${instance.subnetName})` : ""}
              </Link>
            </KeyValue>
          </div>

          <div className="space-y-4 xl:border-l xl:border-line xl:px-5">
            <KeyValue label="Instance type">
              {instance.instanceType} ({instance.vcpu} vCPU, {instance.memoryGiB} GiB)
            </KeyValue>
            <KeyValue label="AMI ID">
              <span className="font-mono text-xs">{instance.amiId}</span>
            </KeyValue>
            <KeyValue label="AMI name">{instance.amiName}</KeyValue>
            <KeyValue label="Platform">{instance.platform}</KeyValue>
            <KeyValue label="Default user">{instance.defaultUser}</KeyValue>
            <KeyValue label="Availability Zone">{instance.az}</KeyValue>
            <KeyValue label="Key pair assigned at launch">
              {instance.keyName ? (
                <Link href="/console/ec2/key-pairs" className={linkCls}>
                  {instance.keyName}
                </Link>
              ) : (
                dash
              )}
            </KeyValue>
            <KeyValue label="IAM Role">
              <IamRoleLink instance={instance} />
            </KeyValue>
          </div>

          <div className="space-y-4 xl:border-l xl:border-line xl:pl-5">
            <KeyValue label="Public IPv4 DNS">
              {instance.publicDns ? (
                <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                  <CopyButton value={instance.publicDns} label="" />
                  {instance.publicDns}
                </span>
              ) : (
                dash
              )}
            </KeyValue>
            <KeyValue label="Private IP DNS name">
              <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                <CopyButton value={instance.privateDns} label="" />
                {instance.privateDns}
              </span>
            </KeyValue>
            <KeyValue label="Launch time">{when(instance.launchTime)}</KeyValue>
            <KeyValue label="Termination protection">
              {instance.terminationProtection ? "Enabled" : "Disabled"}
            </KeyValue>
            <KeyValue label="Tenancy / Monitoring">
              {instance.tenancy} · monitoring {instance.monitoring}
            </KeyValue>
            <KeyValue label="Current on-demand rate">{formatHourly(instance.hourlyRate)}</KeyValue>
            <KeyValue label="Owner ID">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <CopyButton value={instance.ownerId} label="" />
                {instance.ownerId}
              </span>
            </KeyValue>
            <KeyValue label="ARN">
              <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                <CopyButton value={instance.arn} label="" />
                {instance.arn}
              </span>
            </KeyValue>
          </div>
        </div>
      </Panel>

      {instance.userData && (
        <Panel title="User data">
          <pre className="max-h-60 overflow-auto rounded-lg bg-[#0f141a] p-3 font-mono text-xs text-[#e5e7eb]">
            {instance.userData}
          </pre>
        </Panel>
      )}
    </div>
  );
}

function IamRoleLink({ instance }: { instance: InstanceView }) {
  if (!instance.iamRole) return <>{dash}</>;
  return (
    <Link href={`/console/iam/roles/${encodeURIComponent(instance.iamRole)}`} className={linkCls}>
      {instance.iamRole}
    </Link>
  );
}

function SecurityTab({ instance }: { instance: InstanceView }) {
  return (
    <Panel title="Security details">
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <KeyValue label="Owner ID">
          <span className="font-mono text-xs">{instance.ownerId}</span>
        </KeyValue>
        <KeyValue label="Key pair name">
          {instance.keyName ? (
            <Link href="/console/ec2/key-pairs" className={linkCls}>
              {instance.keyName}
            </Link>
          ) : (
            dash
          )}
        </KeyValue>
        <KeyValue label="Termination protection">
          {instance.terminationProtection ? "Enabled" : "Disabled"}
        </KeyValue>
        <KeyValue label="IAM Role">
          <IamRoleLink instance={instance} />
        </KeyValue>
        <KeyValue label="IAM instance profile">
          {instance.iamInstanceProfile ? <span className="font-mono text-xs">{instance.iamInstanceProfile}</span> : dash}
        </KeyValue>
      </div>

      <div className="mt-5">
        <h3 className="text-sm font-bold text-[#414d5c]">
          Security groups ({instance.securityGroups.length})
        </h3>
        {instance.securityGroups.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No security groups attached.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="py-2 pr-4 font-bold">Security group ID</th>
                  <th className="py-2 pr-4 font-bold">Security group name</th>
                </tr>
              </thead>
              <tbody>
                {instance.securityGroups.map((sg) => (
                  <tr key={sg.id} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4 font-mono text-xs">
                      <Link href={`/console/ec2/security-groups?vpc=${instance.vpcId}`} className={linkCls}>
                        {sg.id}
                      </Link>
                    </td>
                    <td className="py-2 pr-4">{sg.name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Panel>
  );
}

function NetworkingTab({ instance }: { instance: InstanceView }) {
  return (
    <Panel title="Networking details">
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        <KeyValue label="Public IPv4 address">
          {instance.publicIp ? (
            <span className="inline-flex items-center gap-1.5 font-mono text-xs">
              <CopyButton value={instance.publicIp} label="" />
              {instance.publicIp}
            </span>
          ) : (
            dash
          )}
        </KeyValue>
        <KeyValue label="Private IPv4 address">
          <span className="inline-flex items-center gap-1.5 font-mono text-xs">
            <CopyButton value={instance.privateIp} label="" />
            {instance.privateIp}
          </span>
        </KeyValue>
        <KeyValue label="Auto-assign public IP">
          {instance.autoAssignPublicIp ? "Enabled" : "Disabled"}
        </KeyValue>
        <KeyValue label="Public IPv4 DNS">
          {instance.publicDns ? (
            <span className="break-all font-mono text-xs">{instance.publicDns}</span>
          ) : (
            dash
          )}
        </KeyValue>
        <KeyValue label="Private IP DNS name">
          <span className="break-all font-mono text-xs">{instance.privateDns}</span>
        </KeyValue>
        <KeyValue label="Availability Zone">{instance.az}</KeyValue>
        <KeyValue label="VPC ID">
          <Link href={`/console/vpc/vpcs/${instance.vpcId}`} className={linkCls}>
            {instance.vpcId}
            {instance.vpcName ? ` (${instance.vpcName})` : ""}
          </Link>
        </KeyValue>
        <KeyValue label="Subnet ID">
          <Link href={`/console/vpc/subnets?vpc=${instance.vpcId}`} className={linkCls}>
            {instance.subnetId}
            {instance.subnetName ? ` (${instance.subnetName})` : ""}
          </Link>
        </KeyValue>
      </div>
    </Panel>
  );
}

function StorageTab({ instance }: { instance: InstanceView }) {
  const rv = instance.rootVolume;
  return (
    <Panel title="Root device and block devices">
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        <KeyValue label="Root device name">{rv?.device ?? dash}</KeyValue>
        <KeyValue label="Root device type">ebs</KeyValue>
        <KeyValue label="EBS-optimized">Yes</KeyValue>
      </div>

      <div className="mt-5 overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="py-2 pr-4 font-bold">Volume ID</th>
              <th className="py-2 pr-4 font-bold">Device name</th>
              <th className="py-2 pr-4 font-bold">Volume type</th>
              <th className="py-2 pr-4 font-bold">Volume size</th>
              <th className="py-2 pr-4 font-bold">Delete on termination</th>
            </tr>
          </thead>
          <tbody>
            {rv ? (
              <tr className="border-b border-line last:border-0">
                <td className="py-2 pr-4 font-mono text-xs">
                  <Link href="/console/ec2/volumes" className={linkCls}>
                    {rv.id}
                  </Link>
                </td>
                <td className="py-2 pr-4 font-mono text-xs">{rv.device}</td>
                <td className="py-2 pr-4">{rv.type}</td>
                <td className="py-2 pr-4">{rv.sizeGiB} GiB</td>
                <td className="py-2 pr-4">{rv.deleteOnTermination ? "Yes" : "No"}</td>
              </tr>
            ) : (
              <tr>
                <td colSpan={5} className="py-4 text-center text-muted">
                  No attached volumes
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function TagsTab({ instance }: { instance: InstanceView }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const rows = instance.tags.filter((t) =>
    `${t.key} ${t.value}`.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <>
      <Panel
        title="Tags"
        count={`(${instance.tags.length})`}
        actions={
          <button type="button" className={btn} onClick={() => setOpen(true)}>
            Manage tags
          </button>
        }
      >
        <FilterBar value={query} onChange={setQuery} placeholder="Filter tags" />
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left">
                <th className="py-2 pr-4 font-bold">Key</th>
                <th className="py-2 pr-4 font-bold">Value</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.key} className="border-b border-line last:border-0">
                  <td className="py-2 pr-4">{t.key}</td>
                  <td className="py-2 pr-4">{t.value || dash}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && <p className="py-4 text-center text-sm text-muted">No tags</p>}
        </div>
      </Panel>
      {open && <ManageInstanceTagsModal instance={instance} onClose={() => setOpen(false)} />}
    </>
  );
}
