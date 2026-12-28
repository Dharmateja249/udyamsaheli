import { connection } from "next/server";
import { Suspense } from "react";
import { SellerOrdersClient } from "@/components/seller/SellerOrdersClient";

async function SellerOrdersShell() {
  await connection();
  return <SellerOrdersClient />;
}

export default function SellerOrdersPage() {
  return (
    <Suspense
      fallback={
        <p className="text-sm text-stone-500">Loading shop orders...</p>
      }
    >
      <SellerOrdersShell />
    </Suspense>
  );
}
