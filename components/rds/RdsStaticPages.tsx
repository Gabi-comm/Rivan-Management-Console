import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight, Database, FileText, Info } from "lucide-react";
import { Breadcrumbs } from "@/components/vpc/ui";

/** Shared bits for the simple RDS pages (exports, reserved instances, custom engines…). */
export function RdsPage({ crumb, children }: { crumb: string; children: ReactNode }) {
  return (
    <div>
      <Breadcrumbs items={[{ label: "RDS", href: "/console/rds" }, { label: crumb }]} />
      <div className="space-y-4 px-4 pb-10 pt-4 sm:px-6">{children}</div>
    </div>
  );
}

export function InfoBanner({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className="flex flex-wrap items-start gap-3 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">
      <Info size={17} className="mt-0.5 shrink-0 text-link" />
      <div className="flex-1">
        <p className="font-bold">{title}</p>
        <p>{children}</p>
      </div>
      {action}
    </div>
  );
}

export function CevSteps() {
  const steps: [ReactNode, string, string][] = [
    [<FileText key="a" size={64} strokeWidth={1} />, "1. Prepare media files", "Download the database installation files and patches from the vendor, then put them in storage the service can read."],
    [<Database key="b" size={64} strokeWidth={1} />, "2. Create custom engine version", "Create a CEV from the uploaded files. Validation takes a while because the installer runs once to check them."],
    [<ArrowRight key="c" size={64} strokeWidth={1} />, "3. Create database", "Create a DB instance that uses the CEV you created in the previous step."],
  ];
  return (
    <div className="mt-4 grid gap-6 md:grid-cols-3">
      {steps.map(([icon, title, body]) => (
        <div key={title}>
          <div className="flex h-24 items-center justify-center text-[#414d5c]">{icon}</div>
          <h3 className="mt-3 text-lg font-bold">{title}</h3>
          <p className="mt-2 text-sm text-[#414d5c]">{body}</p>
        </div>
      ))}
    </div>
  );
}

export function LinkButton({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className="inline-flex items-center gap-1.5 rounded-lg border border-[#424650] bg-white px-3.5 py-1 text-sm font-bold hover:bg-[#f3f3f7]">{children}</Link>;
}
