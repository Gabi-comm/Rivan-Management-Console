"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, ChevronDown, Copy, KeyRound, LogOut, UserRound } from "lucide-react";
import { useDismiss } from "./useDismiss";
import { copyText } from "@/lib/clipboard";

export type ConsoleAccount = {
  accountId: string;
  accountName: string;
  email: string;
  region: string;
};

const fmt = (id: string) => id.replace(/(\d{4})(\d{4})(\d{4})/, "$1-$2-$3");

export function AccountMenu({ account }: { account: ConsoleAccount }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss<HTMLDivElement>(open, close);

  async function copy() {
    await copyText(account.accountId);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function signOut() {
    await fetch("/api/auth/signout", { method: "POST" });
    router.replace("/signin");
    router.refresh();
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex flex-col items-end rounded px-2 py-0.5 text-right leading-tight hover:bg-black/5"
      >
        <span className="flex items-center gap-1 rounded bg-black/[0.07] px-1.5 py-0.5 text-xs font-semibold sm:py-0">
          <UserRound size={14} className="sm:hidden" />
          <span className="hidden max-w-[150px] truncate sm:inline">
            {account.accountName} ({account.accountId})
          </span>
          <ChevronDown size={13} />
        </span>
        <span className="mt-0.5 hidden text-xs sm:block">{account.accountName}</span>
      </button>

      {open && (
        <div className="absolute right-0 top-11 z-50 w-[320px] max-w-[calc(100vw-24px)] rounded-lg border border-line bg-white shadow-xl">
          <div className="space-y-3 p-4 text-sm">
            <div>
              <p className="text-xs text-muted">Account ID</p>
              <div className="mt-0.5 flex items-center gap-2">
                <span className="font-mono font-semibold">{fmt(account.accountId)}</span>
                <button onClick={copy} aria-label="Copy account ID" className="rounded p-1 text-link hover:bg-[#f0f7ff]">
                  {copied ? <Check size={15} /> : <Copy size={15} />}
                </button>
              </div>
            </div>
            <div>
              <p className="text-xs text-muted">Account name</p>
              <p className="font-semibold">{account.accountName}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Root user email</p>
              <p className="truncate">{account.email}</p>
            </div>
          </div>
          <div className="border-t border-line py-1 text-sm">
            <Link
              href="/console/security-credentials"
              onClick={close}
              className="flex items-center gap-2 px-4 py-2 hover:bg-black/[0.04]"
            >
              <KeyRound size={15} /> Security credentials
            </Link>
          </div>
          <div className="border-t border-line p-3">
            <button
              onClick={signOut}
              className="flex w-full items-center justify-center gap-2 rounded-full border border-ink py-2 text-sm font-semibold hover:bg-black/[0.03]"
            >
              <LogOut size={15} /> Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
