import { Suspense } from "react";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";

async function SellerLanding() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?role=seller");
  const shop = await prisma.storefront.findFirst({
    where: { user: { clerkUserId: userId, deletedAt: null } },
    select: { isActive: true, whatsappVerifiedAt: true },
  });
  return redirect(shop?.isActive && shop.whatsappVerifiedAt ? "/seller/orders" : "/seller/profile");
}

export default function SellerPage() {
  return <Suspense fallback={<p role="status">Opening seller studio…</p>}><SellerLanding /></Suspense>;
}
