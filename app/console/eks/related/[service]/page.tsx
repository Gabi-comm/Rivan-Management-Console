import Link from "next/link";
import { ArrowLeft, ExternalLink, Info, Layers } from "lucide-react";
import { Breadcrumbs } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { EksSection } from "@/components/eks/EksUi";
import { findService } from "@/lib/services";
import { requireAccount } from "@/lib/session";

type RelatedServiceMeta = {
  slug: string;
  name: string;
  shortName: string;
  tagline: string;
  description: string;
  highlights: string[];
  docsUrl: string;
  docsLabel: string;
};

const RELATED_SERVICES: Record<string, RelatedServiceMeta> = {
  ecr: {
    slug: "ecr",
    name: "Amazon Elastic Container Registry (Amazon ECR)",
    shortName: "Amazon ECR",
    tagline: "Fully managed Docker and OCI container image registry.",
    description:
      "Amazon ECR stores, manages, scans, and deploys container images and artifacts for workloads running on Amazon EKS clusters. Nodes pull private images from ECR using IAM authentication without managing registry infrastructure.",
    highlights: [
      "Private and public OCI/Docker image repositories with lifecycle policies",
      "Pull-through cache rules and cross-Region / cross-account replication",
      "Automated vulnerability scanning and immutable image tags",
      "Native integration with Amazon EKS worker nodes and IAM roles",
    ],
    docsUrl: "https://docs.aws.amazon.com/AmazonECR/latest/userguide/what-is-ecr.html",
    docsLabel: "Amazon ECR documentation",
  },
  batch: {
    slug: "batch",
    name: "AWS Batch",
    shortName: "AWS Batch",
    tagline: "Fully managed batch computing at scale, including on Amazon EKS.",
    description:
      "AWS Batch plans, schedules, and executes containerized batch computing workloads across AWS compute services, including Amazon EKS clusters. It manages job queues, retries, and pod scheduling for data processing, ML training, and scientific simulations.",
    highlights: [
      "Run batch jobs directly on existing Amazon EKS clusters as Kubernetes pods",
      "Priority job queues, array jobs, and dependency graphs",
      "Automatic retry strategies and fair-share scheduling",
      "Unified monitoring with Amazon CloudWatch and IAM access controls",
    ],
    docsUrl: "https://docs.aws.amazon.com/batch/latest/userguide/what-is-batch.html",
    docsLabel: "AWS Batch documentation",
  },
};

export async function generateMetadata({ params }: { params: Promise<{ service: string }> }) {
  const { service } = await params;
  const meta = RELATED_SERVICES[service.toLowerCase()];
  return { title: meta ? `${meta.shortName} — Amazon EKS` : "Related service — Amazon EKS" };
}

export default async function EksRelatedServicePage({
  params,
}: {
  params: Promise<{ service: string }>;
}) {
  await requireAccount();
  const { service } = await params;
  const key = service.toLowerCase();
  const rivanService = findService(key);
  const meta = RELATED_SERVICES[key];

  const displayName = meta?.shortName ?? rivanService?.name ?? service.toUpperCase();
  const fullName = meta?.name ?? rivanService?.name ?? displayName;
  const docsUrl = meta?.docsUrl ?? "https://docs.aws.amazon.com/eks/latest/userguide/what-is-eks.html";
  const docsLabel = meta?.docsLabel ?? "AWS documentation";

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "EKS", href: "/console/eks" },
          { label: "Related services" },
          { label: displayName },
        ]}
      />
      <div className="space-y-5 px-4 pb-12 pt-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#fff3e6] text-[#ed7100]">
            <Layers size={22} aria-hidden />
          </div>
          <div>
            <h1 className="text-2xl font-bold">{fullName}</h1>
            {meta?.tagline && <p className="text-sm text-[#414d5c]">{meta.tagline}</p>}
          </div>
        </div>

        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-[#b6d4fe] border-l-4 border-l-link bg-[#f0f7ff] px-4 py-3 text-sm text-[#0f141a]"
        >
          <Info size={18} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <div className="min-w-0">
            <p className="font-bold">Not available in Rivan yet</p>
            <p className="mt-0.5 text-xs leading-relaxed text-[#414d5c]">
              {rivanService ? (
                <>
                  {rivanService.name} is available in the main Rivan console.{" "}
                  <Link href={`/console/${rivanService.slug}`} className="font-semibold text-link underline">
                    Open {rivanService.name}
                  </Link>
                </>
              ) : (
                <>
                  {displayName} is shown here for parity with the AWS Amazon EKS console sidebar, but this service has
                  not been implemented in Rivan yet.
                </>
              )}
            </p>
          </div>
        </div>

        <EksSection title={`About ${displayName}`}>
          <p className="text-sm leading-relaxed text-[#414d5c]">
            {meta?.description ??
              `${displayName} is a complementary AWS service commonly used alongside Amazon EKS for container workflows.`}
          </p>

          {meta?.highlights && (
            <ul className="mt-4 list-disc space-y-1.5 pl-5 text-sm text-[#0f141a]">
              {meta.highlights.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <a
              href={docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={btnPrimary}
            >
              <span>{docsLabel}</span>
              <ExternalLink size={14} aria-hidden />
            </a>
            <Link href="/console/eks/dashboard" className={btn}>
              <ArrowLeft size={14} aria-hidden />
              <span>Back to EKS Dashboard</span>
            </Link>
            <Link href="/console/eks" className={btn}>
              View EKS Clusters
            </Link>
          </div>
        </EksSection>
      </div>
    </div>
  );
}
