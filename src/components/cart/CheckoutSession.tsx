"use client";

import { useUser } from "@clerk/nextjs";
import { StoreCartDrawer } from "./StoreCartDrawer";

function CustomerCart() {
  const { isLoaded, user } = useUser();
  const account = user ? user.primaryEmailAddress?.emailAddress || user.fullName || "customer" : null;
  return <StoreCartDrawer isLoaded={isLoaded} account={account} />;
}

export function StoreCartDrawerWithSession() {
  return process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
    ? <CustomerCart />
    : <StoreCartDrawer isLoaded account={null} />;
}
