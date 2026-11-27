"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ExternalLink, Loader2, MailCheck, ShieldCheck } from "lucide-react";
import { Field, inputClass, primaryButton } from "@/components/auth/AuthShell";
import { SecurityVerification } from "@/components/auth/SecurityVerification";

type Step = "email" | "captcha" | "confirm" | "code" | "password";

const ORDER: Step[] = ["email", "captcha", "confirm", "code", "password"];
const LABELS = ["Email", "Security check", "Confirm", "Verify code", "Password"];

async function post(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

export function SignupWizard() {
  const router = useRouter();
  const [step, setStep] = useState<Step | null>(null);
  const [email, setEmail] = useState("");
  const [accountName, setAccountName] = useState("");
  const [captchaOpen, setCaptchaOpen] = useState(false);
  const [inboxUrl, setInboxUrl] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState(0);

  // Resume where the user left off (refresh-safe).
  useEffect(() => {
    fetch("/api/auth/signup", { cache: "no-store" })
      .then((r) => r.json())
      .then((s) => {
        setStep(s.step);
        if (s.email) setEmail(s.email);
        if (s.accountName) setAccountName(s.accountName);
        if (s.step === "captcha") setCaptchaOpen(true);
        if (s.resendIn) setResendAt(Date.now() + s.resendIn);
      })
      .catch(() => setStep("email"));
  }, []);

  if (!step) {
    return (
      <div className="grid min-h-[320px] place-items-center">
        <Loader2 className="animate-spin text-black/40" />
      </div>
    );
  }

  const index = ORDER.indexOf(step);

  return (
    <div>
      <Stepper index={index} />
      <AnimatePresence mode="wait">
        <motion.div
          key={step === "captcha" ? "email" : step}
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -20 }}
          transition={{ duration: 0.25 }}
        >
          {(step === "email" || step === "captcha") && (
            <EmailStep
              email={email}
              accountName={accountName}
              setEmail={setEmail}
              setAccountName={setAccountName}
              resumeCaptcha={step === "captcha"}
              onSubmitted={() => {
                setStep("captcha");
                setCaptchaOpen(true);
              }}
              onReopen={() => setCaptchaOpen(true)}
            />
          )}
          {step === "confirm" && (
            <ConfirmStep
              email={email}
              onSent={(url, resendIn) => {
                setInboxUrl(url);
                setResendAt(Date.now() + resendIn);
                setStep("code");
              }}
            />
          )}
          {step === "code" && (
            <CodeStep
              email={email}
              inboxUrl={inboxUrl}
              resendAt={resendAt}
              onResent={(url, resendIn) => {
                setInboxUrl(url);
                setResendAt(Date.now() + resendIn);
              }}
              onVerified={() => setStep("password")}
            />
          )}
          {step === "password" && (
            <PasswordStep onCreated={() => router.push("/signin?created=1")} />
          )}
        </motion.div>
      </AnimatePresence>

      {captchaOpen && step === "captcha" && (
        <SecurityVerification
          onClose={() => setCaptchaOpen(false)}
          onPassed={() => {
            setCaptchaOpen(false);
            setStep("confirm");
          }}
        />
      )}
    </div>
  );
}

function Stepper({ index }: { index: number }) {
  return (
    <ol className="mb-8 flex items-center gap-1.5" aria-label="Sign-up progress">
      {LABELS.map((label, i) => (
        <li key={label} className="flex flex-1 flex-col gap-1.5">
          <span
            className={`h-1.5 rounded-full transition-colors duration-500 ${
              i < index ? "bg-rivan" : i === index ? "bg-orange" : "bg-black/10"
            }`}
          />
          <span className={`hidden text-[11px] sm:block ${i === index ? "font-semibold text-ink" : "text-muted"}`}>
            {label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function EmailStep(props: {
  email: string;
  accountName: string;
  setEmail: (v: string) => void;
  setAccountName: (v: string) => void;
  resumeCaptcha: boolean;
  onSubmitted: () => void;
  onReopen: () => void;
}) {
  const [errors, setErrors] = useState<{ email?: string; accountName?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (props.resumeCaptcha) {
      props.onReopen();
      return;
    }
    setBusy(true);
    setErrors({});
    const { ok, data } = await post("/api/auth/signup", {
      email: props.email,
      accountName: props.accountName,
    });
    setBusy(false);
    if (ok) props.onSubmitted();
    else setErrors({ [data.field ?? "form"]: data.error ?? "Something went wrong." });
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <h1 className="text-[28px] font-bold tracking-tight">Sign up for Rivan</h1>
        <p className="mt-1 text-sm text-muted">Create a Rivan account to open the Rivan Management Console.</p>
      </div>
      <Field
        label="Root user email address"
        hint="Used for account recovery and as described in the Rivan Privacy Notice."
        error={errors.email}
      >
        <input
          type="email"
          required
          autoComplete="email"
          value={props.email}
          disabled={props.resumeCaptcha}
          onChange={(e) => props.setEmail(e.target.value)}
          className={inputClass}
        />
      </Field>
      <Field
        label="Rivan account name"
        hint="Choose a name for your account. You can change it later in account settings."
        error={errors.accountName}
      >
        <input
          required
          value={props.accountName}
          disabled={props.resumeCaptcha}
          onChange={(e) => props.setAccountName(e.target.value)}
          className={inputClass}
          placeholder="e.g. Gabi-comm"
        />
      </Field>
      {errors.form && <p className="text-sm font-medium text-red-600">{errors.form}</p>}
      <button type="submit" disabled={busy} className={primaryButton}>
        {busy && <Loader2 size={16} className="animate-spin" />}
        {props.resumeCaptcha ? "Continue security verification" : "Verify email address"}
      </button>
      <div className="flex items-center gap-3 text-xs text-muted">
        <span className="h-px flex-1 bg-black/10" /> OR <span className="h-px flex-1 bg-black/10" />
      </div>
      <Link
        href="/signin"
        className="block rounded-full border border-ink py-2.5 text-center text-sm font-semibold hover:bg-black/[0.03]"
      >
        Sign in to an existing Rivan account
      </Link>
    </form>
  );
}

function ConfirmStep({
  email,
  onSent,
}: {
  email: string;
  onSent: (inboxUrl: string, resendIn: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    const { ok, data } = await post("/api/auth/send-code");
    setBusy(false);
    if (ok) onSent(data.inboxUrl, data.resendIn);
    else setError(data.error);
  }

  return (
    <div className="space-y-6">
      <div className="grid h-14 w-14 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
        <ShieldCheck size={30} />
      </div>
      <div>
        <h1 className="text-[28px] font-bold tracking-tight">Confirm it&apos;s you</h1>
        <p className="mt-2 text-[15px] leading-relaxed text-black/70">
          Security check passed. To make sure this email belongs to you, we&apos;ll send a 6-digit
          verification code to:
        </p>
        <p className="mt-3 rounded-lg bg-console px-4 py-3 font-mono text-sm font-semibold">{email}</p>
      </div>
      {error && <p className="text-sm font-medium text-red-600">{error}</p>}
      <button onClick={send} disabled={busy} className={primaryButton}>
        {busy && <Loader2 size={16} className="animate-spin" />}
        Send verification code
      </button>
    </div>
  );
}

function CodeStep(props: {
  email: string;
  inboxUrl: string | null;
  resendAt: number;
  onResent: (inboxUrl: string, resendIn: number) => void;
  onVerified: () => void;
}) {
  const [digits, setDigits] = useState<string[]>(Array(6).fill(""));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const refs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    refs.current[0]?.focus();
    return () => clearInterval(t);
  }, []);

  const wait = Math.max(0, Math.ceil((props.resendAt - now) / 1000));
  const code = digits.join("");

  function setDigit(i: number, v: string) {
    const clean = v.replace(/\D/g, "");
    if (clean.length > 1) {
      // pasted the whole code
      const next = clean.slice(0, 6).split("");
      setDigits([...next, ...Array(6 - next.length).fill("")]);
      refs.current[Math.min(next.length, 5)]?.focus();
      return;
    }
    const next = [...digits];
    next[i] = clean;
    setDigits(next);
    if (clean && i < 5) refs.current[i + 1]?.focus();
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (code.length !== 6) {
      setError("Enter all 6 digits.");
      return;
    }
    setBusy(true);
    setError(null);
    const { ok, data } = await post("/api/auth/verify-code", { code });
    setBusy(false);
    if (ok) props.onVerified();
    else {
      setError(data.error);
      setDigits(Array(6).fill(""));
      refs.current[0]?.focus();
    }
  }

  async function resend() {
    setError(null);
    const { ok, data } = await post("/api/auth/send-code");
    if (ok) props.onResent(data.inboxUrl, data.resendIn);
    else setError(data.error);
  }

  return (
    <form onSubmit={verify} className="space-y-6">
      <div className="grid h-14 w-14 place-items-center rounded-2xl bg-sky/15 text-rivan">
        <MailCheck size={30} />
      </div>
      <div>
        <h1 className="text-[28px] font-bold tracking-tight">Verification code</h1>
        <p className="mt-2 text-[15px] leading-relaxed text-black/70">
          We sent a 6-digit code to <b>{props.email}</b>. Enter it below. The code expires in 10
          minutes.
        </p>
      </div>

      <div className="flex justify-between gap-2" onPaste={(e) => {
        e.preventDefault();
        setDigit(0, e.clipboardData.getData("text"));
      }}>
        {digits.map((d, i) => (
          <input
            key={i}
            ref={(el) => {
              refs.current[i] = el;
            }}
            value={d}
            inputMode="numeric"
            autoComplete={i === 0 ? "one-time-code" : "off"}
            aria-label={`Digit ${i + 1}`}
            maxLength={6}
            onChange={(e) => setDigit(i, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Backspace" && !digits[i] && i > 0) refs.current[i - 1]?.focus();
            }}
            className="h-14 w-full max-w-14 rounded-lg border border-[#8c8c94] text-center font-mono text-2xl font-semibold outline-none focus:border-link focus:ring-2 focus:ring-link/25"
          />
        ))}
      </div>
      {error && <p className="text-sm font-medium text-red-600">{error}</p>}

      <button type="submit" disabled={busy} className={primaryButton}>
        {busy && <Loader2 size={16} className="animate-spin" />}
        Verify
      </button>

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <button
          type="button"
          disabled={wait > 0}
          onClick={resend}
          className="font-medium text-link hover:underline disabled:text-muted disabled:no-underline"
        >
          {wait > 0 ? `Resend code in ${wait}s` : "Resend code"}
        </button>
        {props.inboxUrl && (
          <a
            href={props.inboxUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium text-link hover:underline"
          >
            Open Rivan Mail inbox <ExternalLink size={14} />
          </a>
        )}
      </div>
    </form>
  );
}

function strength(pw: string): number {
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  return s;
}

function PasswordStep({ onCreated }: { onCreated: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const s = strength(password);
  const rules = [
    { ok: password.length >= 8, text: "At least 8 characters" },
    { ok: /[A-Z]/.test(password) && /[a-z]/.test(password), text: "Upper and lower case letters" },
    { ok: /\d/.test(password), text: "At least one number" },
  ];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { ok, data } = await post("/api/auth/set-password", { password, confirm });
    setBusy(false);
    if (ok) {
      setDone(true);
      setTimeout(onCreated, 1400);
    } else setError(data.error);
  }

  if (done) {
    return (
      <div className="grid min-h-[300px] place-items-center text-center">
        <div>
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-emerald-500 text-white"
          >
            <Check size={34} />
          </motion.div>
          <h1 className="mt-5 text-2xl font-bold">Your Rivan account is ready</h1>
          <p className="mt-2 text-sm text-muted">Taking you to sign in…</p>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <h1 className="text-[28px] font-bold tracking-tight">Create your password</h1>
        <p className="mt-1 text-sm text-muted">Email verified. Set the root user password you&apos;ll sign in with.</p>
      </div>
      <Field label="Root user password">
        <input
          type="password"
          autoComplete="new-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={inputClass}
        />
      </Field>
      <div className="flex gap-1.5" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className={`h-1 flex-1 rounded-full transition-colors ${
              i < s ? (s <= 2 ? "bg-red-500" : s <= 3 ? "bg-amber-500" : "bg-emerald-500") : "bg-black/10"
            }`}
          />
        ))}
      </div>
      <ul className="space-y-1 text-xs">
        {rules.map((r) => (
          <li key={r.text} className={`flex items-center gap-1.5 ${r.ok ? "text-emerald-600" : "text-muted"}`}>
            <Check size={13} className={r.ok ? "" : "opacity-30"} /> {r.text}
          </li>
        ))}
      </ul>
      <Field label="Confirm root user password">
        <input
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          className={inputClass}
        />
      </Field>
      {error && <p className="text-sm font-medium text-red-600">{error}</p>}
      <button type="submit" disabled={busy} className={primaryButton}>
        {busy && <Loader2 size={16} className="animate-spin" />}
        Create account
      </button>
    </form>
  );
}
