"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { ArrowRight, TerminalSquare } from "lucide-react";

const fade = (delay: number) => ({
  initial: { opacity: 0, y: 16 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.6, delay, ease: [0.22, 1, 0.36, 1] as const },
});

const LINES = [
  { prompt: true, text: "rivan ec2 run-instances --type t3.micro --region ap-southeast-1" },
  { prompt: false, text: "i-0a7f3c21  pending → running   10.0.1.24" },
  { prompt: true, text: "rivan rds create-db --engine postgres --class db.t3.micro" },
  { prompt: false, text: "rivan-db-1  creating → available   :5432" },
  { prompt: true, text: "rivan ce get-forecast --month current" },
  { prompt: false, text: "Month-to-date $3.41   Forecast $9.87" },
];

export function Hero() {
  return (
    <section className="relative overflow-hidden">
      <div
        aria-hidden
        className="pointer-events-none absolute -right-40 -top-40 h-[520px] w-[520px] rounded-full bg-sky/20 blur-3xl"
      />
      <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 pb-20 pt-16 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:pt-24">
        <div>
          <motion.p
            {...fade(0)}
            className="mb-5 inline-flex items-center gap-2 rounded-full border border-black/10 bg-white px-3 py-1 text-xs font-medium text-black/70"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            Rivan Console · Phase 1
          </motion.p>
          <motion.h1
            {...fade(0.08)}
            className="text-4xl font-semibold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl"
          >
            Your own cloud,
            <br />
            running in your lab.
          </motion.h1>
          <motion.p {...fade(0.16)} className="mt-6 max-w-xl text-lg leading-relaxed text-black/65">
            Rivan Management Console is a self-hosted cloud platform. Design VPCs, launch EC2
            instances, spin up RDS databases and store objects in S3, all from one console on
            your own VMware server.
          </motion.p>
          <motion.div {...fade(0.24)} className="mt-9 flex flex-wrap items-center gap-3">
            <Link
              href="/signup"
              className="inline-flex items-center gap-2 rounded-lg bg-ink px-5 py-3 font-semibold text-white transition hover:bg-black"
            >
              Create a Rivan account <ArrowRight size={18} />
            </Link>
            <Link
              href="/signin"
              className="rounded-lg border border-black/15 bg-white px-5 py-3 font-medium transition hover:border-black/40"
            >
              Sign in to console
            </Link>
          </motion.div>
        </div>

        <motion.div
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.7, delay: 0.2 }}
          className="overflow-hidden rounded-2xl border border-black/10 bg-navy shadow-2xl shadow-navy/30"
        >
          <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
            <span className="h-3 w-3 rounded-full bg-[#ff5f57]" />
            <span className="h-3 w-3 rounded-full bg-[#febc2e]" />
            <span className="h-3 w-3 rounded-full bg-[#28c840]" />
            <span className="ml-3 flex items-center gap-1.5 text-xs text-white/50">
              <TerminalSquare size={14} /> RivanShell
            </span>
          </div>
          <div className="min-h-[260px] space-y-2 p-5 font-mono text-[13px] leading-relaxed">
            {LINES.map((l, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.6 + i * 0.45, duration: 0.35 }}
                className={l.prompt ? "text-white" : "pl-4 text-sky"}
              >
                {l.prompt && <span className="text-emerald-400">rivan@console:~$ </span>}
                {l.text}
              </motion.div>
            ))}
            <motion.span
              aria-hidden
              animate={{ opacity: [1, 0, 1] }}
              transition={{ repeat: Infinity, duration: 1.1 }}
              className="inline-block h-4 w-2 translate-y-0.5 bg-white/80"
            />
          </div>
        </motion.div>
      </div>
    </section>
  );
}
