import { CheckCircle2, Loader2, MinusCircle } from "lucide-react";
import type { InstanceState } from "@/lib/ec2-catalog";

const LABELS: Record<InstanceState, string> = {
  pending: "Pending",
  running: "Running",
  stopping: "Stopping",
  stopped: "Stopped",
  "shutting-down": "Shutting-down",
  terminated: "Terminated",
};

/** Instance lifecycle state badge matching AWS/Rivan console colors and reduced-motion rules. */
export function InstanceStateBadge({ state }: { state: InstanceState }) {
  const label = LABELS[state] ?? state;
  if (state === "running") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-[#00802f]">
        <CheckCircle2 size={14} aria-hidden /> {label}
      </span>
    );
  }
  if (state === "stopped") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-[#db0000]">
        <MinusCircle size={14} aria-hidden /> {label}
      </span>
    );
  }
  if (state === "pending" || state === "stopping" || state === "shutting-down") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-[#0972d3]">
        <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden /> {label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-muted">
      <MinusCircle size={14} aria-hidden /> {label}
    </span>
  );
}

/** EBS volume attachment state badge. */
export function VolumeStateBadge({ state }: { state: "in-use" | "available" }) {
  if (state === "in-use") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-[#00802f]">
        <CheckCircle2 size={14} aria-hidden /> In-use
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-medium text-[#0972d3]">
      <CheckCircle2 size={14} aria-hidden /> Available
    </span>
  );
}
