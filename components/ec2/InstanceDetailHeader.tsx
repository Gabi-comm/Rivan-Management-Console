"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { TRANSITIONAL_STATES } from "@/lib/ec2-catalog";
import type { Ec2LaunchOptions, InstanceView } from "@/lib/ec2-types";
import { RefreshButton } from "@/components/vpc/VpcList";
import { InstanceControls } from "./InstanceControls";

/** Action bar + automatic polling for /console/ec2/instances/[id]. */
export function InstanceDetailHeader({
  instance,
  securityGroups,
  region,
}: {
  instance: InstanceView;
  securityGroups: Ec2LaunchOptions["securityGroups"];
  region: string;
}) {
  const router = useRouter();
  const transitional = TRANSITIONAL_STATES.includes(instance.state);

  useEffect(() => {
    if (!transitional) return;
    const timer = setInterval(() => {
      router.refresh();
    }, 2500);
    return () => clearInterval(timer);
  }, [transitional, router]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <RefreshButton />
      <InstanceControls
        selected={[instance]}
        securityGroups={securityGroups}
        region={region}
      />
    </div>
  );
}
