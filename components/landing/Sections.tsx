"use client";

import Image from "next/image";
import Link from "next/link";
import { motion } from "motion/react";
import { Database, HardDrive, Monitor, Network, Server } from "lucide-react";

const SERVICES = [
  {
    icon: Network,
    name: "VPC",
    color: "#8c4fff",
    text: "Isolated networks with CIDR planning, subnets, route tables, Internet and NAT gateways, and security groups.",
  },
  {
    icon: Server,
    name: "EC2",
    color: "#ed7100",
    text: "Launch, stop and terminate virtual servers. Pick instance types, AMIs and key pairs.",
  },
  {
    icon: Database,
    name: "RDS",
    color: "#c925d1",
    text: "Managed MySQL and PostgreSQL databases placed in private subnets.",
  },
  {
    icon: HardDrive,
    name: "S3",
    color: "#7aa116",
    text: "Buckets and objects with real file storage behind them.",
  },
];

export function Services() {
  return (
    <section id="services" className="py-20 sm:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <p className="text-sm font-semibold uppercase tracking-widest text-rivan">Services</p>
        <h2 className="mt-3 max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">
          The four building blocks of a cloud network
        </h2>
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {SERVICES.map((s, i) => (
            <motion.div
              key={s.name}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.4 }}
              transition={{ delay: i * 0.08, duration: 0.5 }}
              className="rounded-2xl border border-black/10 bg-white p-6 transition hover:-translate-y-1 hover:shadow-xl"
            >
              <span
                className="grid h-11 w-11 place-items-center rounded-xl text-white"
                style={{ background: s.color }}
              >
                <s.icon size={22} />
              </span>
              <h3 className="mt-5 text-lg font-semibold">{s.name}</h3>
              <p className="mt-2 text-sm leading-relaxed text-black/60">{s.text}</p>
            </motion.div>
          ))}
        </div>
      </div>
    </section>
  );
}

const LAB = [
  { label: "VMware Workstation / ESXi", sub: "Your host machine" },
  { label: "Ubuntu Server VM", sub: "Bridged NIC · static IP" },
  { label: "Docker Compose", sub: "Console · Mail · Shell" },
  { label: "Any browser on your LAN", sub: "http://192.168.1.50" },
];

export function Lab() {
  return (
    <section id="lab" className="bg-navy py-20 text-white sm:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <p className="text-sm font-semibold uppercase tracking-widest text-sky">Run it in your lab</p>
        <h2 className="mt-3 max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">
          One VM. Its own IP. Reachable from every machine on your network.
        </h2>
        <div className="mt-12 grid gap-3 md:grid-cols-4">
          {LAB.map((l, i) => (
            <motion.div
              key={l.label}
              initial={{ opacity: 0, x: -16 }}
              whileInView={{ opacity: 1, x: 0 }}
              viewport={{ once: true, amount: 0.5 }}
              transition={{ delay: i * 0.15 }}
              className="relative rounded-xl border border-white/10 bg-white/[0.04] p-5"
            >
              <span className="font-mono text-xs text-sky">0{i + 1}</span>
              <p className="mt-2 font-semibold">{l.label}</p>
              <p className="mt-1 font-mono text-sm text-white/55">{l.sub}</p>
              {i === LAB.length - 1 && <Monitor className="absolute right-4 top-4 text-white/30" size={18} />}
            </motion.div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function CallToAction() {
  return (
    <section className="py-20 sm:py-24">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-8 px-4 sm:px-6 md:flex-row md:items-center">
        <div>
          <h2 className="text-3xl font-semibold tracking-tight">Ready to build your first VPC?</h2>
          <p className="mt-2 text-black/60">Creating an account takes about two minutes.</p>
        </div>
        <div className="flex gap-3">
          <Link href="/signup" className="rounded-lg bg-ink px-5 py-3 font-semibold text-white hover:bg-black">
            Create account
          </Link>
          <Link href="/signin" className="rounded-lg border border-black/15 bg-white px-5 py-3 font-medium hover:border-black/40">
            Sign in
          </Link>
        </div>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-black/10 py-10">
      <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-sm text-black/55 sm:flex-row sm:px-6">
        <div className="flex items-center gap-2.5">
          <Image src="/rivan-logo.png" alt="" width={28} height={28} />
          <span>Rivan Management Console · Rivan Security Inc Academy</span>
        </div>
        <span>Built for the lab. Not affiliated with any public cloud provider.</span>
      </div>
    </footer>
  );
}
