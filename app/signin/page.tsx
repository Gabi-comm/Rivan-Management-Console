import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth/AuthShell";
import { SigninForm } from "./SigninForm";

export const metadata: Metadata = { title: "Sign in" };

export default function SigninPage() {
  return (
    <AuthShell
      aside={{
        title: "Welcome back to Rivan",
        body: "Sign in to manage your VPCs, instances, databases and buckets, open RivanShell, and track this month's cost and forecast.",
      }}
    >
      <Suspense>
        <SigninForm />
      </Suspense>
    </AuthShell>
  );
}
