import { InfoPage } from "@/components/iam/Pages";

export const metadata = { title: "Temporary delegation requests" };

export default function Page() {
  return (
    <InfoPage
      title="Temporary delegation requests"
      crumbs={[{ label: "Temporary delegation requests" }]}
      description="Review requests from AWS partners and services for temporary, scoped access to this account. Approve a request to grant access for a limited time."
      empty="No delegation requests"
      emptyText="Requests appear here when a partner or service asks for temporary access to this account."
    />
  );
}
