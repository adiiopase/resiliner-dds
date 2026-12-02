import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_PIN_COOKIE, verifyAdminPinSessionToken } from "@/lib/adminPin";

const adminPaths = ["/users", "/accounting"];

function getTokenPayload(token?: string) {
  if (!token) return null;
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const value = JSON.parse(json);
    if (typeof value.exp !== "number" || value.exp <= Date.now() / 1000) return null;
    return value as { email?: string; role?: string };
  } catch {
    return null;
  }
}

export function proxy(request: NextRequest) {
  const response = NextResponse.next({ request });
  const token =
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ||
    request.cookies.get("dds_session_token")?.value;
  const user = getTokenPayload(token);

  const pathname = request.nextUrl.pathname;

  const isProtected =
    pathname.startsWith("/dashboard") ||
    pathname.startsWith("/documents") ||
    pathname.startsWith("/digital-docs") ||
    pathname.startsWith("/api-docs") ||
    pathname.startsWith("/billing") ||
    pathname.startsWith("/commande");

  const isAdminPage = adminPaths.some((path) => pathname.startsWith(path));
  const normalizedEmail = user?.email?.toLowerCase();
  const isAdminUser = Boolean(
    user &&
      (user.role === "manager" ||
        normalizedEmail === "adiiopase@gmail.com" ||
        normalizedEmail === "adiopa@yahoo.fr"),
  );

  if ((isProtected || isAdminPage) && !user) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (isAdminPage && !isAdminUser) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  const requiresAdminPin = isAdminPage ||
    (normalizedEmail === "adiiopase@gmail.com" && pathname.startsWith("/dashboard"));

  if (requiresAdminPin && !verifyAdminPinSessionToken(request.cookies.get(ADMIN_PIN_COOKIE)?.value)) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    loginUrl.searchParams.set("requiresAdminPin", "1");
    return NextResponse.redirect(loginUrl);
  }

  return response;
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/documents/:path*",
    "/digital-docs/:path*",
    "/api-docs/:path*",
    "/commande/:path*",
    "/users/:path*",
    "/billing/:path*",
    "/accounting/:path*",
  ],
};
