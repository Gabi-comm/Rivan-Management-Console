"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion, useInView } from "motion/react";
import { useRef } from "react";
import { Pause, Play } from "lucide-react";

const STEPS = [
  {
    title: "Create your Rivan account",
    body: "Sign up with your email and an account name. Verify with a security check and a code sent to your inbox. You get a 12-digit account ID.",
  },
  {
    title: "Pick a region",
    body: "Choose where your resources live, from N. Virginia to Singapore, or a Local Zone like Manila. Switch it from the header at any time.",
  },
  {
    title: "Build a VPC",
    body: "Carve out a private network (10.0.0.0/16), split it into public and private subnets, and attach an Internet Gateway.",
  },
  {
    title: "Launch EC2 instances",
    body: "Start virtual servers in the public subnet. Pick an instance type, a key pair and a security group.",
  },
  {
    title: "Attach an RDS database",
    body: "Run a managed database in the private subnet, reachable only from your instances.",
  },
  {
    title: "Store files in S3",
    body: "Create buckets and upload objects. Your instances reach S3 through the VPC.",
  },
  {
    title: "Watch your cost",
    body: "Every running resource is metered by the hour. Console Home shows month-to-date spend and the month-end forecast.",
  },
];

const appear = {
  initial: { opacity: 0, scale: 0.92 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.92 },
  transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] as const },
};

const draw = {
  initial: { pathLength: 0, opacity: 0 },
  animate: { pathLength: 1, opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.8, ease: "easeInOut" as const },
};

export function HowItWorks() {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.35 });

  useEffect(() => {
    if (!playing || !inView) return;
    const t = setTimeout(() => setStep((s) => (s + 1) % STEPS.length), 3200);
    return () => clearTimeout(t);
  }, [step, playing, inView]);

  return (
    <section id="how" className="border-y border-black/5 bg-white py-20 sm:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="max-w-2xl">
          <p className="text-sm font-semibold uppercase tracking-widest text-rivan">How it works</p>
          <h2 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">
            From sign-up to a running stack in seven steps
          </h2>
        </div>

        <div ref={ref} className="mt-12 grid gap-10 lg:grid-cols-[1fr_1.15fr]">
          <ol className="space-y-1.5">
            {STEPS.map((s, i) => {
              const active = i === step;
              return (
                <li key={s.title}>
                  <button
                    onClick={() => {
                      setStep(i);
                      setPlaying(false);
                    }}
                    className={`w-full rounded-xl px-4 py-3 text-left transition ${
                      active ? "bg-navy text-white shadow-lg" : "hover:bg-black/[0.04]"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span
                        className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-bold ${
                          active ? "bg-sky text-navy" : i < step ? "bg-rivan text-white" : "bg-black/[0.07] text-black/60"
                        }`}
                      >
                        {i + 1}
                      </span>
                      <span className="font-semibold">{s.title}</span>
                    </div>
                    <AnimatePresence initial={false}>
                      {active && (
                        <motion.p
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          className="overflow-hidden pl-10 text-sm leading-relaxed text-white/75"
                        >
                          <span className="block pt-2">{s.body}</span>
                        </motion.p>
                      )}
                    </AnimatePresence>
                  </button>
                </li>
              );
            })}
            <li className="pt-2">
              <button
                onClick={() => setPlaying((p) => !p)}
                className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm text-black/60 hover:bg-black/[0.04]"
              >
                {playing ? <Pause size={15} /> : <Play size={15} />}
                {playing ? "Pause walkthrough" : "Play walkthrough"}
              </button>
            </li>
          </ol>

          <div className="relative rounded-2xl border border-black/10 bg-[#f8fafc] p-3 lg:sticky lg:top-24 lg:self-start">
            <Topology step={step} />
          </div>
        </div>
      </div>
    </section>
  );
}

function Topology({ step }: { step: number }) {
  return (
    <svg viewBox="0 0 560 430" className="h-auto w-full" role="img" aria-label={`Diagram: ${STEPS[step].title}`}>
      <defs>
        <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M20 0H0V20" fill="none" stroke="#e2e8f0" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="560" height="430" rx="12" fill="url(#grid)" />

      <AnimatePresence>
        {/* 1. Account */}
        <motion.g key="account" {...appear}>
          <rect x="16" y="16" width="190" height="44" rx="10" fill="#0b1526" />
          <text x="30" y="35" fill="#94a3b8" fontSize="10" fontFamily="monospace">ACCOUNT</text>
          <text x="30" y="51" fill="#fff" fontSize="13" fontWeight="600" fontFamily="monospace">6318-6034-2131</text>
        </motion.g>

        {/* 2. Region */}
        {step >= 1 && (
          <motion.g key="region" {...appear}>
            <rect x="330" y="16" width="214" height="44" rx="10" fill="#fff" stroke="#38bdf8" strokeWidth="2" />
            <circle cx="350" cy="38" r="6" fill="#38bdf8" />
            <text x="364" y="34" fill="#0f172a" fontSize="12" fontWeight="600">Asia Pacific (Singapore)</text>
            <text x="364" y="50" fill="#64748b" fontSize="11" fontFamily="monospace">ap-southeast-1</text>
          </motion.g>
        )}

        {/* 3. VPC + subnets + IGW */}
        {step >= 2 && (
          <motion.g key="vpc" {...appear}>
            <rect x="16" y="82" width="404" height="300" rx="14" fill="#f5f3ff" stroke="#8c4fff" strokeWidth="2" strokeDasharray="6 4" />
            <text x="32" y="104" fill="#6d28d9" fontSize="12" fontWeight="700">VPC  10.0.0.0/16</text>
            <rect x="32" y="118" width="178" height="248" rx="10" fill="#ecfdf5" stroke="#16a34a" strokeWidth="1.5" />
            <text x="44" y="138" fill="#15803d" fontSize="11" fontWeight="600">Public subnet 10.0.1.0/24</text>
            <rect x="226" y="118" width="178" height="248" rx="10" fill="#eff6ff" stroke="#2563eb" strokeWidth="1.5" />
            <text x="238" y="138" fill="#1d4ed8" fontSize="11" fontWeight="600">Private subnet 10.0.2.0/24</text>
            <rect x="96" y="70" width="52" height="24" rx="6" fill="#8c4fff" />
            <text x="122" y="86" fill="#fff" fontSize="11" fontWeight="700" textAnchor="middle">IGW</text>
          </motion.g>
        )}

        {/* 4. EC2 */}
        {step >= 3 &&
          [0, 1].map((i) => (
            <motion.g key={`ec2-${i}`} {...appear} transition={{ ...appear.transition, delay: i * 0.15 }}>
              <rect x="56" y={160 + i * 96} width="130" height="70" rx="10" fill="#fff" stroke="#ed7100" strokeWidth="2" />
              <rect x="68" y={172 + i * 96} width="30" height="30" rx="6" fill="#ed7100" />
              <text x="83" y={192 + i * 96} fill="#fff" fontSize="10" fontWeight="700" textAnchor="middle">EC2</text>
              <text x="106" y={184 + i * 96} fill="#0f172a" fontSize="11" fontWeight="600">web-{i + 1}</text>
              <text x="106" y={198 + i * 96} fill="#64748b" fontSize="10" fontFamily="monospace">t3.micro</text>
              <circle cx="74" cy={216 + i * 96} r="4" fill="#22c55e" />
              <text x="84" y={220 + i * 96} fill="#16a34a" fontSize="10">running</text>
            </motion.g>
          ))}

        {/* 5. RDS + links */}
        {step >= 4 && (
          <motion.g key="rds" {...appear}>
            <ellipse cx="315" cy="214" rx="50" ry="13" fill="#c925d1" />
            <rect x="265" y="214" width="100" height="70" fill="#c925d1" />
            <ellipse cx="315" cy="284" rx="50" ry="13" fill="#a21caf" />
            <ellipse cx="315" cy="214" rx="50" ry="13" fill="#e879f9" />
            <text x="315" y="252" fill="#fff" fontSize="12" fontWeight="700" textAnchor="middle">RDS</text>
            <text x="315" y="268" fill="#fae8ff" fontSize="10" textAnchor="middle" fontFamily="monospace">postgres :5432</text>
          </motion.g>
        )}
        {step >= 4 && (
          <motion.path key="link-db" d="M186 195 C 225 195, 230 240, 265 245" fill="none" stroke="#c925d1" strokeWidth="2" {...draw} />
        )}
        {step >= 4 && (
          <motion.path key="link-db2" d="M186 291 C 225 291, 230 260, 265 260" fill="none" stroke="#c925d1" strokeWidth="2" {...draw} />
        )}

        {/* 6. S3 */}
        {step >= 5 && (
          <motion.g key="s3" {...appear}>
            <path d="M452 178 L528 178 L520 262 Q490 274 460 262 Z" fill="#7aa116" />
            <ellipse cx="490" cy="178" rx="38" ry="10" fill="#a3c93a" />
            <text x="490" y="226" fill="#fff" fontSize="13" fontWeight="700" textAnchor="middle">S3</text>
            <text x="490" y="292" fill="#3f6212" fontSize="10" textAnchor="middle" fontFamily="monospace">rivan-assets</text>
          </motion.g>
        )}
        {step >= 5 && (
          <motion.path key="link-s3" d="M186 180 C 300 150, 400 150, 452 200" fill="none" stroke="#7aa116" strokeWidth="2" strokeDasharray="5 4" {...draw} />
        )}

        {/* 7. Cost */}
        {step >= 6 && (
          <motion.g key="cost" {...appear}>
            <rect x="16" y="394" width="528" height="28" rx="8" fill="#0b1526" />
            <text x="30" y="412" fill="#94a3b8" fontSize="11">COST</text>
            <text x="76" y="412" fill="#fff" fontSize="11" fontFamily="monospace">MTD $3.41</text>
            <text x="176" y="412" fill="#38bdf8" fontSize="11" fontFamily="monospace">Forecast $9.87</text>
            <text x="300" y="412" fill="#94a3b8" fontSize="10" fontFamily="monospace">2×EC2 $0.0264/h · RDS $0.026/h · NAT $0</text>
          </motion.g>
        )}
      </AnimatePresence>
    </svg>
  );
}
