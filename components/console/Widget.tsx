import type { ReactNode } from "react";
import { GripVertical, MoreVertical } from "lucide-react";

/** Console Home card: drag handle, title + Info link, actions on the right. */
export function Widget({
  title,
  actions,
  children,
  className = "",
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`flex min-w-0 flex-col rounded-2xl border border-line bg-white shadow-sm ${className}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-line px-4 py-3.5">
        <GripVertical size={16} className="text-black/40" aria-hidden />
        <h2 className="whitespace-nowrap text-lg font-bold">{title}</h2>
        <button className="text-xs font-bold text-link hover:underline">Info</button>
        <div className="ml-auto flex items-center gap-2">
          {actions}
          <button aria-label={`${title} options`} className="rounded p-1 text-black/60 hover:bg-black/5">
            <MoreVertical size={17} />
          </button>
        </div>
      </div>
      <div className="flex-1 p-4">{children}</div>
    </section>
  );
}
