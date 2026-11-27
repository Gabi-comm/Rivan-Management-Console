"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bell, CircleDot, LogIn, Sparkles } from "lucide-react";
import { useDismiss } from "./useDismiss";

type Item = { id: string; kind: string; message: string; read: boolean; createdAt: number };
type Running = { id: string; service: string; type: string; name: string; region: string };

function ago(t: number) {
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

export function Notifications() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [running, setRunning] = useState<Running[]>([]);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss<HTMLDivElement>(open, close);
  const unread = items.filter((i) => !i.read).length;

  const load = useCallback(async () => {
    const res = await fetch("/api/console/notifications", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    setItems(data.notifications);
    setRunning(data.running);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && unread) {
      await fetch("/api/console/notifications", { method: "POST" });
      setItems((xs) => xs.map((x) => ({ ...x, read: true })));
    }
  }

  return (
    <div ref={ref} className="relative">
      <button onClick={toggle} aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} className="relative rounded p-2 hover:bg-black/5">
        <Bell size={19} />
        {unread > 0 && (
          <span className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-[#d91515] px-1 text-[10px] font-bold text-white">
            {unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-11 z-50 w-[380px] max-w-[calc(100vw-24px)] rounded-lg border border-line bg-white shadow-xl">
          <div className="border-b border-line px-4 py-3">
            <p className="font-bold">Notifications</p>
          </div>

          <div className="border-b border-line px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">
              Running services ({running.length})
            </p>
            {running.length === 0 ? (
              <p className="mt-1.5 text-sm text-muted">
                Nothing running. Launch a resource from{" "}
                <Link href="/console/ec2" className="text-link hover:underline" onClick={close}>
                  EC2
                </Link>{" "}
                or{" "}
                <Link href="/console/vpc" className="text-link hover:underline" onClick={close}>
                  VPC
                </Link>
                .
              </p>
            ) : (
              <ul className="mt-1.5 space-y-1">
                {running.map((r) => (
                  <li key={r.id} className="flex items-center gap-2 text-sm">
                    <CircleDot size={13} className="text-emerald-500" />
                    <span className="font-medium">{r.name}</span>
                    <span className="text-muted">
                      {r.type} · {r.region}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <ul className="max-h-80 overflow-y-auto">
            {items.length === 0 && <li className="px-4 py-6 text-sm text-muted">No notifications yet.</li>}
            {items.map((n) => (
              <li key={n.id} className="flex gap-3 border-b border-line px-4 py-3 last:border-0">
                <span className="mt-0.5 text-link">
                  {n.kind === "signin" ? <LogIn size={16} /> : <Sparkles size={16} />}
                </span>
                <div className="min-w-0">
                  <p className="text-sm">{n.message}</p>
                  <p className="mt-0.5 text-xs text-muted">{ago(n.createdAt)}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
