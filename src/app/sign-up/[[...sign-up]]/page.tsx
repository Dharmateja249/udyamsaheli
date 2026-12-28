import { RoleAuth } from "@/components/RoleAuth";
import { Suspense } from "react";
import Link from "next/link";

export default function SignUpPage() {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-6">
        <h1 className="text-xl font-bold text-stone-900">Sign Up Setup Pending</h1>
        <p className="text-sm text-stone-600">
          Add <code>NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code> and{" "}
          <code>CLERK_SECRET_KEY</code> to <code>.env</code> to enable Clerk
          email sign-up.
        </p>
        <Link href="/" className="text-sm font-semibold text-orange-700 underline">
          Back to Home
        </Link>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#FFFBF7] px-4 py-12">
      <Suspense fallback={<p role="status">Loading sign-up…</p>}>
        <RoleAuth register />
      </Suspense>
    </main>
  );
}
