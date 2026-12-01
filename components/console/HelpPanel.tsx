"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ChevronRight, ExternalLink, ThumbsDown, ThumbsUp } from "lucide-react";
import { helpTopic, type HelpTopic } from "@/lib/help-topics";

type OpenArg = { key: string; topic?: HelpTopic; fallbackTitle?: string };
type Ctx = { open: (arg: OpenArg) => void; close: () => void; current: string | null };

const HelpContext = createContext<Ctx>({ open: () => {}, close: () => {}, current: null });
export const useHelp = () => useContext(HelpContext);

export const HELP_PANEL_ID = "rivan-help-panel";

/** AWS-style tools panel: Info links open help on the right side of the console. */
export function HelpPanelProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ key: string; topic: HelpTopic } | null>(null);
  const open = useCallback(({ key, topic, fallbackTitle }: OpenArg) => {
    setState({ key, topic: topic ?? helpTopic(key, fallbackTitle) });
  }, []);
  const close = useCallback(() => setState(null), []);

  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, close]);

  return (
    <HelpContext.Provider value={{ open, close, current: state?.key ?? null }}>
      <div className={state ? "xl:pr-[320px]" : undefined}>{children}</div>
      {state && (
        <>
          <div className="fixed inset-0 top-14 z-20 bg-black/20 xl:hidden" onClick={close} aria-hidden="true" />
          <aside
            id={HELP_PANEL_ID}
            aria-label={`Help: ${state.topic.title}`}
            className="fixed bottom-0 right-0 top-14 z-20 w-[320px] max-w-[90vw] overflow-y-auto border-l border-line bg-white shadow-xl xl:shadow-none"
          >
            <HelpBody key={state.key} topicKey={state.key} topic={state.topic} onClose={close} />
          </aside>
        </>
      )}
    </HelpContext.Provider>
  );
}

function HelpBody({ topicKey, topic, onClose }: { topicKey: string; topic: HelpTopic; onClose: () => void }) {
  const [voted, setVoted] = useState<boolean | null>(null);
  const vote = (helpful: boolean) => {
    setVoted(helpful);
    fetch("/api/console/help-feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic: topicKey, helpful }),
    }).catch(() => {});
  };
  return (
    <div className="text-sm">
      <div className="px-6 pb-5 pt-6">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-lg font-bold leading-snug">{topic.title}</h2>
          <button type="button" onClick={onClose} aria-label="Close help panel" className="rounded p-1 text-black/70 hover:bg-black/5">
            <ChevronRight size={20} />
          </button>
        </div>
        <div className="mt-3 space-y-3 leading-relaxed text-[#414d5c]">
          {topic.body.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
          {topic.bullets && (
            <ul className="list-disc space-y-1 pl-5">
              {topic.bullets.map((b, i) => (
                <li key={i} className="break-words">{b}</li>
              ))}
            </ul>
          )}
        </div>
        <h3 className="mt-5 text-lg font-bold">Was this content helpful?</h3>
        {voted === null ? (
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => vote(true)} className="inline-flex items-center gap-2 rounded-lg border border-[#7d8998] px-3 py-1.5 font-bold hover:bg-[#f2f3f3]">
              <ThumbsUp size={15} /> Yes
            </button>
            <button type="button" onClick={() => vote(false)} className="inline-flex items-center gap-2 rounded-lg border border-[#7d8998] px-3 py-1.5 font-bold hover:bg-[#f2f3f3]">
              <ThumbsDown size={15} /> No
            </button>
          </div>
        ) : (
          <p className="mt-3 text-[#414d5c]">Thanks for your feedback.</p>
        )}
      </div>
      {!!topic.learnMore?.length && (
        <div className="border-t border-line px-6 py-5">
          <h3 className="flex items-center gap-1.5 text-lg font-bold">
            Learn more <ExternalLink size={15} />
          </h3>
          <ul className="mt-3 space-y-2">
            {topic.learnMore.map((l) => (
              <li key={l.href}>
                <a href={l.href} target="_blank" rel="noreferrer" className="underline decoration-[#7d8998] underline-offset-4 hover:text-link">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
