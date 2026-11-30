"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { Check, Settings } from "lucide-react";
import { locationLabel } from "@/lib/regions";
import type { ConsoleAccount } from "./AccountMenu";
import { useDismiss } from "./useDismiss";

/** Header Settings menu: current Region and account, notifications, billing and sign-out. */
export function SettingsMenu({ account }: { account: ConsoleAccount }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [cleared, setCleared] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss<HTMLDivElement>(open, close);

  async function markRead() {
    await fetch("/api/console/notifications", { method: "POST" }).catch(() => {});
    setCleared(true);
    router.refresh();
    setTimeout(() => setCleared(false), 1500);
  }

  async function signOut() {
    await fetch("/api/auth/signout", { method: "POST" });
    router.replace("/signin");
    router.refresh();
  }

  const row = "flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-[#f0f7ff]";
  return (
    <div ref={ref} className="relative hidden sm:block">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label="Settings"
        aria-expanded={open}
        title="Settings"
        className={`rounded p-2 hover:bg-black/5 ${open ? "bg-black/[0.07]" : ""}`}
      >
        <Settings size={19} />
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-50 w-[320px] max-w-[calc(100vw-24px)] rounded-lg border border-line bg-white text-sm shadow-xl">
          <p className="border-b border-line px-4 py-3 font-bold">Settings</p>
          <dl className="space-y-2 px-4 py-3">
            <div>
              <dt className="text-xs text-muted">Current Region</dt>
              <dd className="font-semibold">{locationLabel(account.region)}</dd>
              <dd className="text-xs text-muted">Change it with the Region menu next to this button. It&apos;s saved to your account.</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Account</dt>
              <dd className="font-semibold">{account.accountName} ({account.accountId})</dd>
              <dd className="text-xs text-muted">{account.email}</dd>
            </div>
          </dl>
          <div className="border-t border-line px-2 py-2">
            <button onClick={markRead} className={row}>
              Mark all notifications as read
              {cleared && <Check size={15} className="text-[#037f0c]" aria-label="Done" />}
            </button>
            <Link href="/console/billing" onClick={close} className={row}>Billing and Cost Management</Link>
            <button onClick={signOut} className={row}>Sign out</button>
          </div>
        </div>
      )}
    </div>
  );
}
