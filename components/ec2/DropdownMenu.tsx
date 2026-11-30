"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useDismiss } from "@/components/console/useDismiss";
import { btn } from "@/components/vpc/styles";

export type MenuItem = {
  id: string;
  label: string;
  disabled?: boolean;
  dividerBefore?: boolean;
  danger?: boolean;
  onSelect: () => void;
};

/** Keyboard-accessible dropdown menu that closes on outside click or Escape. */
export function DropdownMenu({
  label,
  items,
  footerHint,
  widthClass = "w-60",
  disabled = false,
}: {
  label: string;
  items: MenuItem[];
  footerHint?: string;
  widthClass?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const containerRef = useDismiss<HTMLDivElement>(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const firstEnabled = menuRef.current?.querySelector<HTMLButtonElement>(
      'button[role="menuitem"]:not(:disabled)',
    );
    firstEnabled?.focus();
  }, [open]);

  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }

  function onMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
      return;
    }
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [],
    );
    if (!buttons.length) return;
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      buttons[(idx + 1) % buttons.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      buttons[(idx - 1 + buttons.length) % buttons.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      buttons[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      buttons[buttons.length - 1]?.focus();
    } else if (e.key === "Tab") {
      close(false);
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        className={btn}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {label} <ChevronDown size={15} aria-hidden />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={`absolute right-0 z-30 mt-1 ${widthClass} rounded-lg border border-line bg-white py-1 shadow-lg`}
        >
          {items.map((item) => (
            <div key={item.id} role="none">
              {item.dividerBefore && <div role="separator" className="my-1 border-t border-line" />}
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  close(false);
                  item.onSelect();
                }}
                className={`block w-full px-3 py-1.5 text-left text-sm outline-none hover:bg-[#f3f3f7] focus:bg-[#f0f7ff] disabled:text-[#8c8c94] disabled:hover:bg-white ${
                  item.danger && !item.disabled ? "text-[#db0000]" : "text-[#0f141a]"
                }`}
              >
                {item.label}
              </button>
            </div>
          ))}
          {footerHint && <p className="border-t border-line px-3 pb-1 pt-1.5 text-xs text-muted">{footerHint}</p>}
        </div>
      )}
    </div>
  );
}
