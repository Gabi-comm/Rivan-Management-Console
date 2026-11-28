import { AccountBpaClient } from "@/components/s3/AccountBpaClient";
import { Breadcrumbs } from "@/components/vpc/ui";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Block Public Access settings for this account" };

export default async function AccountBpaPage() {
  await requireAccount();
  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Block Public Access settings for this account" },
        ]}
      />
      <AccountBpaClient />
    </div>
  );
}
