import { Suspense } from "react";
import { S3Shell } from "@/components/s3/S3Shell";
import { recordVisit } from "@/lib/console-data";
import { requireAccount } from "@/lib/session";

export default async function S3Layout({ children }: LayoutProps<"/console/s3">) {
  const account = await requireAccount();
  recordVisit(account.id, "s3");
  return (
    <Suspense>
      <S3Shell>{children}</S3Shell>
    </Suspense>
  );
}
