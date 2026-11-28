"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { btnPrimary } from "./styles";

const CHOICES = [
  {
    id: "endpoint",
    label: "Create a VPC endpoint",
    hint: "Connect your VPC to an endpoint service, a resource or a service network.",
    href: "/console/vpc/endpoints?create=1",
  },
  {
    id: "service-network",
    label: "Create a service network",
    hint: "Group services and resources, and apply the same access rules to all of them.",
    href: "/console/vpc/service-networks?create=1",
  },
  {
    id: "resource-config",
    label: "Create a resource configuration",
    hint: "Describe a resource, like a database, that you want to share.",
    href: "/console/vpc/resource-configurations?create=1",
  },
];

/** The "Get started" card: pick what to create, then open its create form. */
export function PrivateLinkStart() {
  const router = useRouter();
  const [choice, setChoice] = useState(CHOICES[0].id);
  const picked = CHOICES.find((c) => c.id === choice)!;
  return (
    <div className="rounded-xl bg-white p-5 text-[#0f141a] shadow-lg">
      <h2 className="text-xl font-bold leading-snug">Get started with Rivan PrivateLink and VPC Lattice</h2>
      <fieldset className="mt-4 space-y-3">
        <legend className="sr-only">What do you want to create?</legend>
        {CHOICES.map((c) => (
          <label key={c.id} className="flex cursor-pointer items-start gap-2.5">
            <input type="radio" name="start" className="mt-1 h-4 w-4 accent-[#0972d3]" checked={choice === c.id} onChange={() => setChoice(c.id)} />
            <span>
              <span className="block text-[15px] font-semibold">{c.label}</span>
              <span className="block text-xs text-[#414d5c]">{c.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <button className={`${btnPrimary} mt-5 py-1.5`} onClick={() => router.push(picked.href)}>
        {picked.label}
      </button>
    </div>
  );
}
