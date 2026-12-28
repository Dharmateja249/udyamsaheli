import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";

const isBypassedPublicRoute = createRouteMatcher([
  "/store/(.*)",
  "/terms",
  "/privacy",
  "/manifest.json",
  "/.well-known/(.*)",
  "/api/v1/health",
  "/api/v1/webhooks/(.*)",
  "/api/v1/internal/sweep",
]);

// The marketplace stays public but needs Clerk's session handshake on a fresh visit.
const isClerkPublicAuthPage = createRouteMatcher(["/", "/sign-in(.*)", "/sign-up(.*)"]);

const clerkHandler = clerkMiddleware(async (auth, request) => {
  if (request.method === "POST" && request.nextUrl.pathname === "/api/v1/orders" && !(await auth()).userId) {
    return NextResponse.json({ error: "Authentication required" }, {
      status: 401,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  if (!isClerkPublicAuthPage(request)) {
    await auth.protect();
  }
});

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  if (isBypassedPublicRoute(request)) {
    return NextResponse.next();
  }
  return clerkHandler(request, event);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
