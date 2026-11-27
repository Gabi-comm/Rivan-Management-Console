import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

/** Split layout for sign-up / sign-in: brand panel left, form card right. */
export function AuthShell({
  children,
  aside,
}: {
  children: ReactNode;
  aside: { title: string; body: string };
}) {
  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <header className="flex h-16 items-center px-4 sm:px-8">
        <Link href="/" className="flex items-center gap-2.5">
          <Image src="/rivan-logo.png" alt="Rivan Security Academy logo" width={34} height={34} />
          <span className="font-semibold tracking-tight">Rivan Management Console</span>
        </Link>
      </header>

      <main className="flex flex-1 items-start justify-center px-4 pb-16 pt-4 sm:items-center">
        <div className="grid w-full max-w-4xl overflow-hidden rounded-2xl border border-black/10 bg-white shadow-xl md:grid-cols-[0.9fr_1.1fr]">
          <aside className="relative hidden overflow-hidden bg-navy p-10 text-white md:block">
            <div aria-hidden className="absolute -bottom-24 -right-24 h-72 w-72 rounded-full bg-sky/25 blur-3xl" />
            <Image src="/rivan-logo.png" alt="" width={72} height={72} className="relative" />
            <h2 className="relative mt-8 text-2xl font-semibold leading-snug">{aside.title}</h2>
            <p className="relative mt-4 text-sm leading-relaxed text-white/70">{aside.body}</p>
          </aside>
          <section className="p-6 sm:p-10">{children}</section>
        </div>
      </main>
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-sm font-semibold">{label}</span>
      {hint && <span className="mt-0.5 block text-xs text-muted">{hint}</span>}
      <span className="mt-1.5 block">{children}</span>
      {error && <span className="mt-1 block text-xs font-medium text-red-600">{error}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-lg border border-[#8c8c94] bg-white px-3 py-2.5 text-[15px] outline-none transition focus:border-link focus:ring-2 focus:ring-link/25";

export const primaryButton =
  "inline-flex w-full items-center justify-center gap-2 rounded-full bg-orange px-5 py-2.5 font-semibold text-ink transition hover:bg-[#ec7211] disabled:cursor-not-allowed disabled:opacity-60";
