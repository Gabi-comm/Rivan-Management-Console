"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  MessageSquare,
  PanelLeft,
  Plus,
  X,
} from "lucide-react";
import { findService } from "@/lib/services";
import { Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";

type NavItem = {
  label: string;
  href: string;
  /** True for links that navigate outside the EKS console (another Rivan service or external docs). */
  external?: boolean;
  /** True for external http(s) URLs opened in a new tab. */
  newTab?: boolean;
  createHref?: string;
  createLabel?: string;
};

type RelatedServiceSpec = {
  slug: string;
  label: string;
  /** Optional subpath when the service exists in Rivan (e.g. EC2 Instance Types). */
  consoleHref?: string;
};

const RELATED_SERVICE_SPECS: RelatedServiceSpec[] = [
  { slug: "ecr", label: "Amazon ECR" },
  { slug: "batch", label: "AWS Batch" },
  { slug: "vpc", label: "VPC", consoleHref: "/console/vpc" },
  { slug: "ec2", label: "EC2 Instance Types", consoleHref: "/console/ec2/instance-types" },
  { slug: "cloudwatch", label: "CloudWatch", consoleHref: "/console/cloudwatch" },
  { slug: "billing", label: "Billing", consoleHref: "/console/billing" },
];

function buildRelatedServiceItems(): NavItem[] {
  return RELATED_SERVICE_SPECS.map((spec) => {
    const exists = Boolean(findService(spec.slug));
    if (exists) {
      return {
        label: spec.label,
        href: spec.consoleHref ?? `/console/${spec.slug}`,
        external: true,
      };
    }
    return {
      label: spec.label,
      href: `/console/eks/related/${spec.slug}`,
    };
  });
}

const PRIMARY_ITEMS: NavItem[] = [
  {
    label: "Dashboard",
    href: "/console/eks/dashboard",
  },
  {
    label: "Clusters",
    href: "/console/eks",
    createHref: "/console/eks/clusters/create",
    createLabel: "Create cluster",
  },
];

const EKS_ANYWHERE_ITEMS: NavItem[] = [
  {
    label: "Enterprise Subscriptions",
    href: "/console/eks/eks-anywhere/subscriptions",
  },
];

const RELATED_SERVICE_ITEMS: NavItem[] = buildRelatedServiceItems();

const EKS_DOCS_URL = "https://docs.aws.amazon.com/eks/latest/userguide/what-is-eks.html";

/** EKS console frame: collapsible left navigation + mobile drawer + feedback modal + page content. */
export function EksShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  return (
    <div className="flex min-h-[calc(100vh-56px)]">
      {/* Desktop sidebar */}
      {open && (
        <aside className="sticky top-14 hidden h-[calc(100vh-56px)] w-[270px] shrink-0 overflow-y-auto border-r border-line bg-white lg:block">
          <Sidebar
            onClose={() => setOpen(false)}
            onOpenFeedback={() => setFeedbackOpen(true)}
          />
        </aside>
      )}

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/30" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[280px] max-w-[85vw] overflow-y-auto bg-white shadow-xl">
            <Sidebar
              onClose={() => setMobileOpen(false)}
              onNavigate={() => setMobileOpen(false)}
              onOpenFeedback={() => {
                setMobileOpen(false);
                setFeedbackOpen(true);
              }}
            />
          </aside>
        </div>
      )}

      <div className="min-w-0 flex-1">
        <div className={`px-4 pt-3 sm:px-6 ${open ? "lg:hidden" : ""}`}>
          <button
            type="button"
            onClick={() => (window.innerWidth >= 1024 ? setOpen(true) : setMobileOpen(true))}
            aria-label="Open navigation"
            className="rounded-md p-1.5 text-link hover:bg-[#f0f7ff]"
          >
            <PanelLeft size={20} />
          </button>
        </div>
        {children}
      </div>

      {feedbackOpen && (
        <FeedbackModal
          onClose={() => setFeedbackOpen(false)}
          onSubmitted={() => {
            setFeedbackOpen(false);
            setToast("Thank you for your feedback on the Amazon EKS console.");
          }}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 flex max-w-sm items-start gap-2.5 rounded-xl border border-[#b7e4c7] bg-[#f2fbf5] px-4 py-3 text-sm text-[#0f141a] shadow-lg"
        >
          <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-[#00802f]" aria-hidden />
          <span className="flex-1">{toast}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss message"
            className="rounded p-0.5 text-black/50 hover:bg-black/5"
          >
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

function Sidebar({
  onClose,
  onNavigate,
  onOpenFeedback,
}: {
  onClose: () => void;
  onNavigate?: () => void;
  onOpenFeedback: () => void;
}) {
  const pathname = usePathname();
  const [anywhereOpen, setAnywhereOpen] = useState(true);

  const inAnywhere = pathname.startsWith("/console/eks/eks-anywhere");
  const showAnywhereItems = anywhereOpen || inAnywhere;

  function isActive(item: NavItem) {
    if (item.external || item.newTab) return false;
    if (item.href === "/console/eks") {
      return pathname === "/console/eks" || pathname.startsWith("/console/eks/clusters");
    }
    return pathname === item.href || pathname.startsWith(`${item.href}/`);
  }

  return (
    <nav className="flex min-h-full flex-col pb-8 pt-5" aria-label="Amazon Elastic Kubernetes Service navigation">
      <div className="flex items-start justify-between gap-2 px-6">
        <Link
          href="/console/eks/dashboard"
          onClick={onNavigate}
          className={`text-[17px] font-bold leading-snug hover:text-link ${
            pathname === "/console/eks/dashboard" ? "text-link" : "text-[#0f141a]"
          }`}
        >
          Amazon Elastic Kubernetes Service
        </Link>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close navigation"
          className="mt-0.5 shrink-0 rounded p-1 text-black/60 hover:bg-black/5"
        >
          <ChevronLeft size={20} />
        </button>
      </div>

      <div className="mt-5 flex-1 space-y-4">
        {/* Primary navigation: Dashboard, Clusters */}
        <ul className="space-y-0.5">
          {PRIMARY_ITEMS.map((item) => {
            const active = isActive(item);
            return (
              <li key={item.href} className="group flex items-center pr-3">
                <Link
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-6 pr-2 text-[14px] leading-snug hover:text-link ${
                    active ? "font-bold text-link" : "text-black/85"
                  }`}
                >
                  <span className="truncate">{item.label}</span>
                </Link>
                {item.createHref && (
                  <Link
                    href={item.createHref}
                    onClick={onNavigate}
                    title={item.createLabel}
                    aria-label={item.createLabel}
                    className="shrink-0 rounded p-1 text-black/45 hover:bg-[#f0f7ff] hover:text-link focus-visible:text-link"
                  >
                    <Plus size={15} />
                  </Link>
                )}
              </li>
            );
          })}
        </ul>

        {/* Collapsible Amazon EKS Anywhere section */}
        <div className="border-t border-line pt-3">
          <button
            type="button"
            onClick={() => setAnywhereOpen((v) => !v)}
            aria-expanded={showAnywhereItems}
            className="flex w-full items-center gap-1.5 px-5 py-1.5 text-left text-[13px] font-bold text-[#0f141a] hover:text-link"
          >
            {showAnywhereItems ? (
              <ChevronDown size={15} className="shrink-0 text-black/60" aria-hidden />
            ) : (
              <ChevronRight size={15} className="shrink-0 text-black/60" aria-hidden />
            )}
            <span>Amazon EKS Anywhere</span>
          </button>
          {showAnywhereItems && (
            <ul className="mt-0.5 space-y-0.5">
              {EKS_ANYWHERE_ITEMS.map((item) => {
                const active = isActive(item);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      className={`flex min-w-0 items-center gap-2 py-1.5 pl-10 pr-4 text-[14px] leading-snug hover:text-link ${
                        active ? "font-bold text-link" : "text-black/85"
                      }`}
                    >
                      <span className="truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Related services */}
        <div className="border-t border-line pt-3">
          <div className="px-6 pb-1 text-xs font-bold uppercase tracking-wide text-muted">
            Related services
          </div>
          <ul className="space-y-0.5">
            {RELATED_SERVICE_ITEMS.map((item) => {
              const active = isActive(item);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={`flex min-w-0 items-center gap-2 py-1.5 pl-6 pr-4 text-[14px] leading-snug hover:text-link ${
                      active ? "font-bold text-link" : "text-black/85"
                    }`}
                  >
                    <span className="truncate">{item.label}</span>
                    {item.external && <ExternalLink size={14} className="shrink-0 text-black/50" aria-hidden />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      {/* Bottom links: Documentation & Submit feedback */}
      <div className="mt-6 border-t border-line pt-3">
        <ul className="space-y-0.5">
          <li>
            <a
              href={EKS_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onNavigate}
              className="flex items-center gap-2 py-1.5 pl-6 pr-4 text-[14px] leading-snug text-black/85 hover:text-link"
            >
              <span>Documentation</span>
              <ExternalLink size={14} className="shrink-0 text-black/50" aria-hidden />
            </a>
          </li>
          <li>
            <button
              type="button"
              onClick={onOpenFeedback}
              className="flex w-full items-center gap-2 py-1.5 pl-6 pr-4 text-left text-[14px] leading-snug text-black/85 hover:text-link"
            >
              <span>Submit feedback</span>
              <MessageSquare size={14} className="shrink-0 text-black/50" aria-hidden />
            </button>
          </li>
        </ul>
      </div>
    </nav>
  );
}

const FEEDBACK_CATEGORIES = [
  "General console experience",
  "Clusters and compute",
  "Dashboard and insights",
  "EKS Anywhere subscriptions",
  "Documentation",
];

function FeedbackModal({
  onClose,
  onSubmitted,
}: {
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const [category, setCategory] = useState(FEEDBACK_CATEGORIES[0]);
  const [rating, setRating] = useState<number>(5);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit() {
    if (!comment.trim()) {
      setError("Please share a short note before submitting.");
      return;
    }
    onSubmitted();
  }

  return (
    <Modal
      title="Submit feedback — Amazon EKS"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} onClick={submit}>
            Submit feedback
          </button>
        </>
      }
    >
      <p className="text-sm text-[#414d5c]">
        Tell us what works well or what could be improved in the Amazon EKS console experience.
      </p>
      <div className="mt-4 space-y-3">
        <label className="block text-sm font-semibold">
          Topic
          <select
            className={`${field} mt-1 font-normal`}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {FEEDBACK_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>

        <div>
          <div className="text-sm font-semibold">Overall experience</div>
          <div className="mt-1.5 flex items-center gap-1.5" role="radiogroup" aria-label="Experience rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={rating === n}
                onClick={() => setRating(n)}
                className={`rounded-lg border px-3 py-1 text-sm font-semibold transition ${
                  rating === n
                    ? "border-link bg-[#f0f7ff] text-link"
                    : "border-line bg-white text-[#414d5c] hover:bg-[#f9f9fa]"
                }`}
              >
                {n}
              </button>
            ))}
            <span className="ml-2 text-xs text-muted">1 = Needs work, 5 = Great</span>
          </div>
        </div>

        <label className="block text-sm font-semibold">
          Comments
          <textarea
            rows={4}
            className={`${field} mt-1 font-normal`}
            placeholder="Share your feedback or suggestions…"
            value={comment}
            onChange={(e) => {
              setComment(e.target.value);
              if (error) setError(null);
            }}
          />
        </label>
        {error && <p className="text-xs font-medium text-[#db0000]">{error}</p>}
      </div>
    </Modal>
  );
}
