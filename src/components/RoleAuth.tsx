"use client";

import { SignIn, SignUp, useUser } from "@clerk/nextjs";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Brand } from "@/components/AccountMenu";

export function RoleAuth({ register = false }: { register?: boolean }) {
  const query = useSearchParams();
  const { isLoaded, user } = useUser();
  const redirect = query.get("redirect_url");
  const path = register ? "/sign-up" : "/sign-in";
  // Direct account entry can choose a workspace. Checkout, Clerk handshakes and
  // protected deep links retain their original destination throughout auth.
  const seller = query.get("role") === "seller" ||
    (!query.has("role") && !!redirect && /^(?:https?:\/\/[^/]+)?\/seller(?:\/|$)/.test(redirect));
  const role = seller ? "seller" : "customer";
  const destination = seller ? "/seller" : "/";
  const next = redirect ? undefined : destination;
  const otherPath = (register ? "/sign-in" : "/sign-up") + (redirect ? "" : "?role=" + role);

  return (
    <div className="flex w-full max-w-[26rem] flex-col items-center gap-5">
      <Brand />
      {isLoaded && user ? (
        <div className="space-y-4 text-center">
          <p className="text-stone-700">Signed in as {user.fullName || user.primaryEmailAddress?.emailAddress || "a member"}</p>
          <Link href="/" className="inline-block rounded-xl bg-teal-900 px-4 py-3 font-semibold text-white">Shop as a customer</Link>
          <Link href="/seller" className="block font-semibold text-orange-800">Open seller studio →</Link>
        </div>
      ) : (
        <>
          {!redirect && (
            <nav aria-label="Choose how to use your account" className="grid w-full max-w-96 grid-cols-2 gap-1 rounded-2xl bg-orange-100/80 p-1.5">
              {(["customer", "seller"] as const).map(option => (
                <Link key={option} href={path + "?role=" + option} aria-current={option === role ? "page" : undefined}
                  className={option === role ? "rounded-xl bg-white p-3 text-center text-sm font-bold text-teal-950 shadow-sm" : "rounded-xl p-3 text-center text-sm font-medium text-stone-700 hover:bg-orange-50"}>
                  {option === "seller" ? "Seller" : "Customer"}
                </Link>
              ))}
            </nav>
          )}
          <p className="text-center text-sm text-stone-700">
            {seller ? "Manage your shop, products and incoming orders." :
              redirect ? "Sign in to continue where you left off." : "Shop from local sellers and track your orders."}
          </p>
          {register ? (
            <SignUp key={role} routing="path" path="/sign-up" signInUrl={otherPath}
              forceRedirectUrl={next} signInForceRedirectUrl={next} />
          ) : (
            <SignIn key={role} routing="path" path="/sign-in" signUpUrl={otherPath}
              forceRedirectUrl={next} signUpForceRedirectUrl={next} />
          )}
          <p className="text-center text-xs text-stone-600">One account lets you shop and sell. Switch anytime from your account menu.</p>
        </>
      )}
    </div>
  );
}
