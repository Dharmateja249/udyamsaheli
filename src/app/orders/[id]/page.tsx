import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { CustomerOrderClient } from "@/components/orders/CustomerOrderClient";

async function CustomerOrderDetailShell({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;
  return <CustomerOrderClient orderId={id} />;
}

export default function CustomerOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <main className="min-h-screen bg-[#FFFBF7] px-4 py-8 text-stone-900 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <nav className="flex items-center justify-between border-b border-stone-200 pb-4 text-sm">
          <Link href="/orders" className="font-bold text-orange-800 hover:underline">
            ← My Orders
          </Link>
          <Link href="/" className="text-xs font-medium text-stone-500 hover:underline">
            UdyamSaheli Home
          </Link>
        </nav>

        <Suspense
          fallback={
            <p className="text-sm text-stone-500">Loading order details...</p>
          }
        >
          <CustomerOrderDetailShell params={params} />
        </Suspense>
      </div>
    </main>
  );
}
