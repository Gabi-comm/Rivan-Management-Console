import { InfoPage } from "@/components/iam/Pages";

export const metadata = { title: "Credential Broker" };

export default function Page() {
  return (
    <InfoPage
      title="Credential Broker"
      crumbs={[{ label: "Credential Broker" }]}
      description="Preview: broker short-lived credentials for workloads that can't use IAM roles directly, instead of distributing long-term access keys."
      empty="No credential brokers"
      emptyText="Rivan workloads get temporary credentials from IAM roles: EC2 instance profiles and sts assume-role."
    />
  );
}
