import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { SignupWizard } from "./SignupWizard";

export const metadata: Metadata = { title: "Sign up" };

export default function SignupPage() {
  return (
    <AuthShell
      aside={{
        title: "Explore the Rivan Console",
        body: "Build VPCs, launch EC2 instances, run RDS databases and store files in S3, all on your own lab server. Every account gets its own 12-digit account ID, region settings and cost tracking.",
      }}
    >
      <SignupWizard />
    </AuthShell>
  );
}
