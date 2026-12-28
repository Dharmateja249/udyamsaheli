import Link from "next/link";
import { AccountMenu } from "@/components/AccountMenu";
import { RoleSwitcher } from "@/components/RoleSwitcher";
import { connection } from "next/server";
import { Suspense } from "react";
import { CustomerOrdersListClient } from "@/components/orders/CustomerOrdersListClient";

async function CustomerOrdersShell() {
  await connection();
  return <CustomerOrdersListClient />;
}

export default function CustomerOrdersPage() {
  return (
    <main className="min-h-screen bg-[#FFFBF7] px-4 py-8 text-stone-900 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <nav className="flex items-center justify-between border-b border-stone-200 pb-4 text-sm">
          <Link href="/" className="font-bold text-orange-800 hover:underline">
            ← UdyamSaheli
          </Link>
          <AccountMenu />
        </nav>

        <Suspense fallback={null}>
          <RoleSwitcher current="Customer" />
        </Suspense>
        <Suspense
          fallback={
            <p className="text-sm text-stone-500">Loading your orders...</p>
          }
        >
          <CustomerOrdersShell />
        </Suspense>
      </div>
    </main>
  );
}
