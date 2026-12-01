"use client";

import { HELP_PANEL_ID, useHelp } from "./HelpPanel";
import { topicKey, type HelpTopic } from "@/lib/help-topics";

/**
 * The "Info" link next to headings and fields. Opens the help panel.
 * Pass `topic` (a key in lib/help-topics.ts), or `title` to derive the key, or a full `content`.
 * `variant="dotted"` is the small dotted-underline style used next to actions and fields.
 */
export function InfoLink({
  topic,
  title,
  content,
  variant = "heading",
  className = "",
}: {
  topic?: string;
  title?: string;
  content?: HelpTopic;
  variant?: "heading" | "dotted";
  className?: string;
}) {
  const { open, current } = useHelp();
  const key = topic ?? (title ? topicKey(title) : content ? topicKey(content.title) : "help");
  const style =
    variant === "dotted"
      ? "text-[11px] font-bold text-[#5f6b7a] underline decoration-dashed decoration-[#5f6b7a] underline-offset-4 hover:text-link"
      : "text-xs font-bold text-link hover:underline";
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        open({ key, topic: content, fallbackTitle: title });
      }}
      aria-controls={HELP_PANEL_ID}
      aria-expanded={current === key}
      className={`ml-2 align-middle ${style} ${className}`}
    >
      Info
    </button>
  );
}
