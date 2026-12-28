import { connection } from "next/server";
import { Suspense } from "react";
import { SellerOrderClient } from "@/components/seller/SellerOrderClient";

async function SellerOrderDetailShell({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;
  return <SellerOrderClient orderId={id} />;
}

export default function SellerOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <p className="text-sm text-stone-500">Loading order details...</p>
      }
    >
      <SellerOrderDetailShell params={params} />
    </Suspense>
  );
}
