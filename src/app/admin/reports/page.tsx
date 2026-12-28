import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { AdminReportsClient } from "@/components/AdminReportsClient";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { isAdminClerkId } from "@/lib/admin";
import { RoleSwitcher } from "@/components/RoleSwitcher";

async function AdminReportsShell() {
  await connection();
  const { userId } = await auth();
  if (!isAdminClerkId(userId)) redirect("/");
  return (
    <main className="min-h-screen bg-[#FFFBF7] px-4 py-8 text-stone-900 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <nav className="flex items-center justify-between text-sm">
          <Link href="/" className="font-bold text-orange-800">
            ← UdyamSaheli
          </Link>
          <span className="text-xs text-stone-500">Admin Moderation</span>
        </nav>
        <RoleSwitcher current="Admin" />
        <AdminReportsClient />
      </div>
    </main>
  );
}

export default function AdminReportsPage() {
  return (
    <Suspense fallback={<p role="status">Checking access…</p>}>
      <AdminReportsShell />
    </Suspense>
  );
}
