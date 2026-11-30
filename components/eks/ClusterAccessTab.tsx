"use client";

import { useState } from "react";
import { Download, Terminal } from "lucide-react";
import { EKS_ROUTES, type EksCluster } from "@/lib/eks-types";
import { ErrorAlert } from "@/components/vpc/ui";
import { btnPrimary } from "@/components/vpc/styles";
import { CopyableCommand, EksSection } from "./EksUi";
import { downloadBlob } from "./format";

export function ClusterAccessTab({
  cluster,
  region,
}: {
  cluster: EksCluster;
  region: string;
}) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canDownload = cluster.status === "ACTIVE" || cluster.status === "UPDATING";
  const filename = `${cluster.name}-kubeconfig.yaml`;

  async function handleDownload() {
    setDownloading(true);
    setError(null);
    const res = await downloadBlob(EKS_ROUTES.kubeconfig(cluster.name), filename);
    setDownloading(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't download kubeconfig.");
    }
  }

  return (
    <div className="space-y-4">
      <EksSection
        title="Kubeconfig download"
        hint="Download a ready-to-use kubeconfig file for kubectl access from RivanShell or your workstation."
      >
        <ErrorAlert message={error} />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={btnPrimary}
            disabled={!canDownload || downloading}
            onClick={handleDownload}
          >
            <Download size={15} aria-hidden />{" "}
            {downloading ? "Downloading…" : "Download kubeconfig"}
          </button>
          {!canDownload ? (
            <span className="text-xs text-muted">
              Available once the cluster status is ACTIVE.
            </span>
          ) : cluster.simulated ? (
            <span className="text-xs text-[#8a5a00]">
              Simulation mode: downloads a placeholder kubeconfig without a live API server.
            </span>
          ) : null}
        </div>

        <div className="mt-4 space-y-2.5 rounded-xl border border-line bg-[#f9f9fa] p-4">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-[#414d5c]">
            <Terminal size={14} aria-hidden /> Using kubeconfig in RivanShell
          </div>
          <CopyableCommand
            label="Save and verify nodes"
            command={`mkdir -p ~/.kube && cp ~/Downloads/${filename} ~/.kube/config && chmod 600 ~/.kube/config && kubectl get nodes`}
          />
        </div>
      </EksSection>

      <EksSection
        title="AWS CLI & IAM access"
        hint="IAM authentication and EKS REST API endpoints are scheduled for F5.2."
      >
        <CopyableCommand
          label="AWS CLI kubeconfig command"
          badge="Coming in F5.2"
          command={`aws eks update-kubeconfig --region ${region} --name ${cluster.name}`}
        />
        <p className="mt-2.5 text-xs text-[#414d5c]">
          In Wave 2 (F5.2), Rivan EKS adds the EKS REST API endpoint (<code className="font-mono">eks.rivan.internal</code>),
          STS <code className="font-mono">get-token</code> webhook verification, and IAM access entries mapped to{" "}
          <code className="font-mono">cluster-admin</code>, <code className="font-mono">admin</code>,{" "}
          <code className="font-mono">edit</code>, and <code className="font-mono">view</code>.
        </p>
      </EksSection>
    </div>
  );
}
