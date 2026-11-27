"use client";

import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useState } from "react";
import { CircleHelp, Settings, SquareTerminal } from "lucide-react";
import { AccountMenu, type ConsoleAccount } from "./AccountMenu";
import { Notifications } from "./Notifications";
import { RegionPicker } from "./RegionPicker";
import { SearchBar } from "./SearchBar";
import { ServicesMenu } from "./ServicesMenu";

const RivanShellDrawer = dynamic(() => import("./RivanShell").then((m) => m.RivanShellDrawer), {
  ssr: false,
});

export function Header({ account }: { account: ConsoleAccount }) {
  const [shellOpen, setShellOpen] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-line bg-white">
        <div className="flex h-14 items-center gap-2 px-3 sm:gap-3 sm:px-4">
          <Link href="/console" className="flex shrink-0 items-center gap-2" aria-label="Console Home">
            <Image src="/rivan-logo.png" alt="" width={30} height={30} />
            <span className="hidden text-sm font-bold tracking-tight lg:inline">Rivan</span>
          </Link>
          <ServicesMenu />
          <SearchBar />

          <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
            <button
              onClick={() => setShellOpen((o) => !o)}
              aria-label="RivanShell"
              aria-pressed={shellOpen}
              title="RivanShell"
              className={`rounded p-2 hover:bg-black/5 ${shellOpen ? "bg-black/[0.07]" : ""}`}
            >
              <SquareTerminal size={19} />
            </button>
            <span className="mx-1 hidden h-6 w-px bg-line sm:block" />
            <Notifications />
            <button aria-label="Help" title="Help" className="hidden rounded p-2 hover:bg-black/5 sm:block">
              <CircleHelp size={19} />
            </button>
            <button aria-label="Settings" title="Settings" className="hidden rounded p-2 hover:bg-black/5 sm:block">
              <Settings size={19} />
            </button>
            <RegionPicker initial={account.region} />
            <AccountMenu account={account} />
          </div>
        </div>
      </header>
      {shellOpen && <RivanShellDrawer region={account.region} onClose={() => setShellOpen(false)} />}
    </>
  );
}
