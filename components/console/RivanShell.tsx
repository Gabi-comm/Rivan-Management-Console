"use client";

import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, RotateCcw, TerminalSquare, X } from "lucide-react";
import "@xterm/xterm/css/xterm.css";

type Status = "connecting" | "connected" | "closed" | "error";

/**
 * RivanShell: a real Ubuntu bash in a per-account Docker container.
 * The browser gets a 60-second ticket from /api/console/shell-token, then opens a
 * WebSocket to the shell-gateway service (through Nginx at /shell/).
 */
export function RivanShellDrawer({
  region,
  onClose,
  instance,
}: {
  region: string;
  onClose: () => void;
  /** EC2 Instance Connect: a shell on this instance instead of RivanShell. */
  instance?: { id: string; user: string };
}) {
  const instanceId = instance?.id;
  const hostRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [message, setMessage] = useState("");
  const [tall, setTall] = useState(false);
  const [session, setSession] = useState(0); // bump to reconnect

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let cleanup = () => {};

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !hostRef.current) return;

      const term = new Terminal({
        cursorBlink: true,
        fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
        fontSize: 13,
        theme: { background: "#0b1526", foreground: "#e2e8f0", cursor: "#38bdf8" },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(hostRef.current);
      fit.fit();
      if (instanceId) {
        term.writeln(`\x1b[36mEC2 Instance Connect\x1b[0m · \x1b[33m${instanceId}\x1b[0m`);
        term.writeln("Connecting to the instance…");
      } else {
        term.writeln(`\x1b[36mRivanShell\x1b[0m · region \x1b[33m${region}\x1b[0m`);
        term.writeln("Connecting to your Ubuntu environment…");
      }

      const res = await fetch("/api/console/shell-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(instanceId ? { instanceId } : {}),
      });
      if (!res.ok) {
        const { error } = (await res.json().catch(() => ({}))) as { error?: string };
        setStatus("error");
        setMessage(error ?? "Your session expired. Sign in again.");
        return;
      }
      const { token, url } = (await res.json()) as { token: string; url: string | null };
      const base =
        url || `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/shell/`;
      ws = new WebSocket(`${base}?token=${encodeURIComponent(token)}`);
      ws.binaryType = "arraybuffer";
      const connectTimer = setTimeout(() => {
        if (ws && ws.readyState === WebSocket.CONNECTING) ws.close();
      }, 8000);

      const sendSize = () => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      };

      ws.onopen = () => {
        clearTimeout(connectTimer);
        setStatus("connected");
        sendSize();
        term.focus();
      };
      ws.onmessage = (e) => {
        term.write(typeof e.data === "string" ? e.data : new Uint8Array(e.data));
      };
      ws.onclose = (e) => {
        clearTimeout(connectTimer);
        if (disposed) return;
        setStatus(e.code === 1000 ? "closed" : "error");
        setMessage(
          e.reason ||
            (e.code === 1006
              ? "Can't reach the RivanShell gateway. It runs as a Docker service on the Rivan VM (see deploy/VMWARE_SETUP.md)."
              : "Session ended."),
        );
        term.writeln("\r\n\x1b[31m[session closed]\x1b[0m");
      };

      const input = term.onData((data) => {
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "input", data }));
      });
      const ro = new ResizeObserver(() => {
        try {
          fit.fit();
          sendSize();
        } catch {
          /* drawer animating */
        }
      });
      ro.observe(hostRef.current);

      cleanup = () => {
        clearTimeout(connectTimer);
        ro.disconnect();
        input.dispose();
        ws?.close(1000);
        term.dispose();
      };
    })();

    return () => {
      disposed = true;
      cleanup();
    };
  }, [region, session, instanceId]);

  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-40 flex flex-col border-t border-black/20 bg-navy shadow-[0_-12px_32px_rgba(0,0,0,0.25)] transition-[height] ${
        tall ? "h-[75vh]" : "h-[340px]"
      }`}
      role="region"
      aria-label={instance ? `EC2 Instance Connect ${instance.id}` : "RivanShell"}
    >
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-white/10 px-3 text-sm text-white">
        <TerminalSquare size={16} className="text-sky" />
        <span className="font-semibold">{instance ? "EC2 Instance Connect" : "RivanShell"}</span>
        <span className="font-mono text-xs text-white/50">{instance ? `${instance.user}@${instance.id}` : region}</span>
        <span
          className={`ml-1 inline-flex items-center gap-1.5 text-xs ${
            status === "connected" ? "text-emerald-400" : status === "connecting" ? "text-amber-300" : "text-red-300"
          }`}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-current" />
          {status}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {(status === "error" || status === "closed") && (
            <button
              onClick={() => {
                setStatus("connecting");
                setMessage("");
                setSession((s) => s + 1);
              }}
              aria-label="Reconnect"
              className="rounded p-1.5 hover:bg-white/10"
            >
              <RotateCcw size={15} />
            </button>
          )}
          <button onClick={() => setTall((t) => !t)} aria-label={tall ? "Shrink" : "Expand"} className="rounded p-1.5 hover:bg-white/10">
            {tall ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          <button onClick={onClose} aria-label={instance ? "Close EC2 Instance Connect" : "Close RivanShell"}className="rounded p-1.5 hover:bg-white/10">
            <X size={16} />
          </button>
        </div>
      </div>
      {message && status !== "connected" && (
        <p className="shrink-0 bg-red-950/60 px-4 py-1.5 text-xs text-red-200">{message}</p>
      )}
      <div ref={hostRef} key={session} className="min-h-0 flex-1 px-2 py-1" />
    </div>
  );
}
