"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Loader2, RefreshCw, Volume2, X } from "lucide-react";
import { inputClass } from "./AuthShell";

/** The "Security Verification" CAPTCHA modal. */
export function SecurityVerification({
  onPassed,
  onClose,
}: {
  onPassed: () => void;
  onClose: () => void;
}) {
  const [svg, setSvg] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setSvg(null);
    const res = await fetch("/api/auth/captcha", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Couldn't load the challenge.");
      return;
    }
    setSvg(data.svg);
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    // Initial challenge for this modal.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function speak() {
    const res = await fetch("/api/auth/captcha/audio", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(data.spoken);
    u.rate = 0.75;
    window.speechSynthesis.speak(u);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!answer.trim()) {
      setError("Type the characters you see.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/verify-captcha", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answer }),
    });
    const data = await res.json();
    setBusy(false);
    if (res.ok) {
      onPassed();
      return;
    }
    setError(data.error);
    setAnswer("");
    load();
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true" aria-labelledby="sv-title">
      <motion.form
        onSubmit={submit}
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        className="w-full max-w-[720px] rounded-xl bg-white p-6 shadow-2xl sm:p-7"
      >
        <div className="flex items-center justify-between">
          <h2 id="sv-title" className="text-2xl font-bold">Security Verification</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 hover:bg-black/5">
            <X size={26} />
          </button>
        </div>

        <div className="mt-6 flex items-stretch gap-3 rounded border border-ink p-3">
          <div className="grid flex-1 place-items-center py-3">
            <div className="captcha-frame h-[86px] w-[250px]" aria-label="Security characters image">
              {svg ? (
                <div className="h-full w-full" dangerouslySetInnerHTML={{ __html: svg }} />
              ) : (
                <div className="grid h-full place-items-center bg-black/5">
                  <Loader2 className="animate-spin text-black/40" />
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-col justify-center gap-3">
            <button
              type="button"
              onClick={speak}
              aria-label="Play audio challenge"
              className="grid h-14 w-14 place-items-center rounded border border-ink hover:bg-black/5"
            >
              <Volume2 size={22} />
            </button>
            <button
              type="button"
              onClick={() => {
                setAnswer("");
                load();
              }}
              aria-label="Get new characters"
              className="grid h-14 w-14 place-items-center rounded border border-ink hover:bg-black/5"
            >
              <RefreshCw size={22} />
            </button>
          </div>
        </div>

        <label className="mt-6 block">
          <span className="text-[15px]">Type the characters as shown above</span>
          <input
            ref={inputRef}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={`${inputClass} mt-2 rounded-sm`}
          />
        </label>
        {error && <p className="mt-2 text-sm font-medium text-red-600">{error}</p>}

        <div className="mt-6 flex items-center justify-end gap-6">
          <button
            type="button"
            onClick={() => {
              setAnswer("");
              setError(null);
            }}
            className="font-semibold text-black/60 hover:text-black"
          >
            Reset
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-sm bg-orange px-7 py-2.5 font-bold text-ink hover:bg-[#ec7211] disabled:opacity-60"
          >
            {busy ? "Checking…" : "Submit"}
          </button>
        </div>
      </motion.form>
    </div>
  );
}
