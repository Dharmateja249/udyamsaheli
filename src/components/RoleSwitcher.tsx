import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { isAdminClerkId } from "@/lib/admin";
import { SellerEntry } from "./AccountMenu";

const destinations = {
  Customer: "/",
  Seller: "/seller",
  Admin: "/admin/reports",
} as const;

type Role = keyof typeof destinations;

export async function RoleSwitcher({ current }: { current: Role }) {
  const userId = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
    ? (await auth()).userId
    : null;
  if (!userId) return current === "Customer" ? <SellerEntry /> : null;

  const roles: Role[] = ["Customer", "Seller"];
  if (isAdminClerkId(userId)) roles.push("Admin");

  return (
    <div role="group" aria-label="Switch role"
      className="inline-flex max-w-full items-center gap-1 rounded-full bg-[#f5eee4] p-1 text-sm font-semibold">
      {roles.map(role => (
        <Link key={role} href={destinations[role]} prefetch={false}
          aria-current={role === current ? "page" : undefined}
          className="flex min-h-10 items-center gap-1.5 rounded-full px-3 text-stone-700 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700 aria-[current=page]:bg-[#17473d] aria-[current=page]:text-white sm:px-4">
          {role === current && <span aria-hidden="true">✓</span>}
          {role}
        </Link>
      ))}
    </div>
  );
}
