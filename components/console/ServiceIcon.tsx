import { Activity, Boxes, Database, HardDrive, Network, Receipt, Server, ShieldCheck, type LucideIcon } from "lucide-react";
import { findService } from "@/lib/services";

const ICONS: Record<string, LucideIcon> = {
  vpc: Network,
  ec2: Server,
  rds: Database,
  eks: Boxes,
  s3: HardDrive,
  billing: Receipt,
  cloudwatch: Activity,
  iam: ShieldCheck,
};

export function ServiceIcon({ slug, size = 28 }: { slug: string; size?: number }) {
  const s = findService(slug);
  const Icon = ICONS[slug] ?? Server;
  return (
    <span
      className="grid shrink-0 place-items-center rounded-md text-white"
      style={{ background: s?.color ?? "#5f6b7a", width: size, height: size }}
      aria-hidden
    >
      <Icon size={Math.round(size * 0.58)} />
    </span>
  );
}
