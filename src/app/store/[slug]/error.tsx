"use client";

import Link from "next/link";

export default function StorefrontError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#FFFBF7] px-6 text-center text-stone-900">
      <h1 className="text-2xl font-bold">Could not load this shop right now</h1>
      <p className="mt-2 max-w-md text-sm text-stone-600">
        The store page hit a temporary issue. Please refresh or try again.
      </p>
      <div className="mt-5 flex gap-3">
        <button
          type="button"
          onClick={reset}
          className="rounded-xl bg-orange-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-800"
        >
          Retry
        </button>
        <Link
          href="/"
          className="rounded-xl border border-stone-300 bg-white px-5 py-2.5 text-sm font-semibold text-stone-800"
        >
          UdyamSaheli Home
        </Link>
      </div>
    </main>
  );
}
