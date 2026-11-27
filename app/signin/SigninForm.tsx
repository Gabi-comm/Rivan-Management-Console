"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Field, inputClass, primaryButton } from "@/components/auth/AuthShell";

export function SigninForm() {
  const router = useRouter();
  const params = useSearchParams();
  const created = params.get("created") === "1";
  const next = params.get("next");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBusy(false);
      setError(data.error ?? "Sign-in failed.");
      return;
    }
    // Only allow internal console paths as the redirect target.
    const target = next && next.startsWith("/console") ? next : "/console";
    router.replace(target);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      {created && (
        <div className="flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <span>Your Rivan account was created. Sign in with your root user email and password.</span>
        </div>
      )}
      <div>
        <h1 className="text-[28px] font-bold tracking-tight">Sign in</h1>
        <p className="mt-1 text-sm text-muted">Root user: the email and password you signed up with.</p>
      </div>
      <Field label="Root user email address">
        <input
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={inputClass}
        />
      </Field>
      <Field label="Password">
        <input
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={inputClass}
        />
      </Field>
      {error && <p className="text-sm font-medium text-red-600">{error}</p>}
      <button type="submit" disabled={busy} className={primaryButton}>
        {busy && <Loader2 size={16} className="animate-spin" />}
        Sign in
      </button>
      <div className="flex items-center gap-3 text-xs text-muted">
        <span className="h-px flex-1 bg-black/10" /> New to Rivan? <span className="h-px flex-1 bg-black/10" />
      </div>
      <Link
        href="/signup"
        className="block rounded-full border border-ink py-2.5 text-center text-sm font-semibold hover:bg-black/[0.03]"
      >
        Create a new Rivan account
      </Link>
    </form>
  );
}
