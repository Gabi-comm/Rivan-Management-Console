import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifyToken } from "@/lib/jwt";

/**
 * Optimistic route guard. Console pages still re-check the session against the
 * database (lib/session.ts requireAccount).
 */
export async function proxy(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const signedIn = token ? !!(await verifyToken(token, "console")) : false;
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/console") && !signedIn) {
    const url = new URL("/signin", request.url);
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  if ((pathname === "/signin" || pathname === "/signup") && signedIn) {
    return NextResponse.redirect(new URL("/console", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/console/:path*", "/signin", "/signup"],
};
