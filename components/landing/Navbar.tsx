import Image from "next/image";
import Link from "next/link";

export function Navbar() {
  return (
    <header className="sticky top-0 z-40 border-b border-black/5 bg-paper/85 backdrop-blur">
      <nav className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5">
          <Image src="/rivan-logo.png" alt="Rivan Security Academy logo" width={36} height={36} priority />
          <span className="text-[15px] font-semibold leading-tight tracking-tight">
            Rivan <span className="hidden sm:inline">Management Console</span>
          </span>
        </Link>

        <div className="hidden items-center gap-7 text-sm text-black/70 md:flex">
          <a href="#how" className="hover:text-black">How it works</a>
          <a href="#services" className="hover:text-black">Services</a>
          <a href="#lab" className="hover:text-black">Run it in your lab</a>
        </div>

        <div className="flex items-center gap-2 sm:gap-4">
          <Link href="/signin" className="whitespace-nowrap px-1 py-2 text-sm font-medium text-ink hover:underline sm:px-2">
            Sign in<span className="hidden sm:inline"> to console</span>
          </Link>
          <Link
            href="/signup"
            className="whitespace-nowrap rounded-lg bg-ink px-3 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-black sm:px-4"
          >
            Create account
          </Link>
        </div>
      </nav>
    </header>
  );
}
