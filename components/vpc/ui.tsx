"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, CheckCircle2, Copy, MinusCircle, X } from "lucide-react";
import { copyText } from "@/lib/clipboard";

export { btn, btnPrimary, field, fieldError } from "./styles";

export function Breadcrumbs({ items }: { items: { label: string; href?: string }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm sm:px-6">
      {items.map((item, i) => (
        <span key={i} className="flex items-center gap-2">
          {i > 0 && <span className="text-black/40">/</span>}
          {item.href ? (
            <Link href={item.href} className="underline decoration-1 underline-offset-2 hover:text-link">
              {item.label}
            </Link>
          ) : (
            <span>{item.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

import { InfoLink } from "@/components/console/InfoLink";
export { InfoLink };

export function StatusText({ state, ok: forceOk }: { state: string; ok?: boolean }) {
  const ok = forceOk ?? ["available", "attached", "associated", "active"].includes(state);
  const label = state.charAt(0).toUpperCase() + state.slice(1);
  if (ok)
    return (
      <span className="inline-flex items-center gap-1 text-[#00802f]">
        <CheckCircle2 size={14} /> {label}
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 text-muted">
      <MinusCircle size={14} /> {label}
    </span>
  );
}

export function OffText({ children = "Off" }: { children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 text-muted">
      <MinusCircle size={14} /> {children}
    </span>
  );
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        copyText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      title={done ? "Copied" : `Copy ${label || value}`}
      aria-label={`Copy ${label || value}`}
      className="inline-flex shrink-0 items-center gap-1 align-middle text-[#0f141a] hover:text-link"
    >
      {done ? <Check size={15} className="text-[#00802f]" /> : <Copy size={15} />}
      {label && <span>{label}</span>}
    </button>
  );
}

export function Tabs({
  tabs,
  active,
  onChange,
}: {
  tabs: { id: string; label: string }[];
  active: string;
  onChange: (id: string) => void;
}) {
  return (
    <div role="tablist" className="flex overflow-x-auto border-b border-[#c6c6cd]">
      {tabs.map((t, i) => (
        <div key={t.id} className="flex items-center">
          {i > 0 && <span className="h-5 w-px bg-[#c6c6cd]" />}
          <button
            role="tab"
            aria-selected={active === t.id}
            onClick={() => onChange(t.id)}
            className={`whitespace-nowrap border-b-[3px] px-5 pb-2 pt-2.5 text-sm font-bold transition ${
              active === t.id ? "border-link text-link" : "border-transparent text-[#0f141a] hover:text-link"
            }`}
          >
            {t.label}
          </button>
        </div>
      ))}
    </div>
  );
}

export function Panel({
  title,
  count,
  actions,
  children,
  className = "",
}: {
  title: ReactNode;
  count?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-2xl border border-line bg-white shadow-sm ${className}`}>
      <div className="flex flex-wrap items-center gap-3 px-5 pb-2 pt-4">
        <h2 className="text-lg font-bold">
          {title}
          {count && <span className="font-normal text-muted"> {count}</span>}
          <InfoLink title={typeof title === "string" ? title : undefined} />
        </h2>
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className="px-5 pb-5">{children}</div>
    </section>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[#0f141a]/40 p-4 pt-[10vh]">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${wide ? "max-w-3xl" : "max-w-xl"} rounded-2xl bg-white shadow-2xl`}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-lg font-bold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded p-1 text-black/60 hover:bg-black/5">
            <X size={20} />
          </button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto px-5 py-4">{children}</div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}

export function KeyValue({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-sm font-bold text-[#414d5c]">{label}</div>
      <div className="mt-0.5 break-words text-sm">{children}</div>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-4 w-7 rounded-full transition ${checked ? "bg-link" : "bg-[#414d5c]"}`}
      >
        <span
          className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${checked ? "left-3.5" : "left-0.5"}`}
        />
      </button>
      {label}
    </label>
  );
}

/** JSON request helper: returns { ok, error, errors } without throwing. */
export async function send(url: string, method: string, body?: unknown) {
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; errors?: Record<string, string> } & Record<
      string,
      unknown
    >;
    return { ok: res.ok, ...data };
  } catch {
    return { ok: false, error: "Network error. Check your connection and try again." } as {
      ok: boolean;
      error?: string;
      errors?: Record<string, string>;
    } & Record<string, unknown>;
  }
}

export function ErrorAlert({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="mb-3 rounded-lg border-2 border-[#db0000] bg-[#fff7f7] px-3 py-2 text-sm text-[#db0000]">
      {message}
    </div>
  );
}
