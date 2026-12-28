"use client";

import { useClerk, useUser } from "@clerk/nextjs";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

export function Brand() {
  return (
    <Link href="/" className="inline-flex items-center gap-2 text-[1.25rem] font-bold tracking-tight text-[#17473d] sm:text-2xl">
      <svg aria-hidden="true" viewBox="0 0 40 40" className="size-9" fill="none">
        <rect width="40" height="40" rx="12" fill="#b54521" />
        <path d="M9 19v11h22V19M8 16l3-6h18l3 6a4 4 0 0 1-8 0 4 4 0 0 1-8 0 4 4 0 0 1-8 0Z" stroke="white" strokeWidth="2" strokeLinejoin="round" />
        <path d="M17 30v-6h6v6" stroke="white" strokeWidth="2" />
      </svg>
      UdyamSaheli
    </Link>
  );
}

const item = "block w-full rounded-lg px-3 py-2.5 text-left text-sm font-medium text-stone-800 hover:bg-orange-50";

function SessionMenu({ home }: { home: boolean }) {
  const { isLoaded, user } = useUser();
  const clerk = useClerk();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function closeOutside(e: Event) {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!isLoaded) return <span aria-label="Loading account" role="status" className="h-9 w-20 animate-pulse rounded-full bg-stone-100" />;
  if (!user) return (
    <Link href="/sign-in" className="inline-flex items-center gap-2 rounded-full border border-stone-300 bg-white px-4 py-2 text-sm font-semibold text-stone-900 hover:border-orange-700">
      Sign in
    </Link>
  );

  const identity = user.fullName || user.primaryEmailAddress?.emailAddress || user.primaryPhoneNumber?.phoneNumber || "My account";
  return (
    <div className="relative" ref={menu}>
      <button type="button" ref={trigger} aria-expanded={open} aria-label="My account" onClick={() => setOpen(!open)}
        className="flex items-center gap-2 rounded-full border border-stone-200 bg-white p-1 pr-2 text-sm font-semibold text-stone-900 hover:border-orange-700">
        <span className="grid size-8 place-items-center rounded-full bg-[#17473d] font-bold text-white">{identity[0].toUpperCase()}</span>
        <span className="hidden max-w-32 truncate sm:inline">{user.firstName || "My account"}</span>
        <span className="sm:hidden">{home ? "Account" : "Me"}</span>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.7"/></svg>
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-60 max-w-[80vw] rounded-2xl border border-stone-200 bg-white p-2 text-left shadow-lg" onClick={() => setOpen(false)}>
          <div className="break-words border-b border-stone-100 px-3 py-3 text-sm font-semibold text-stone-900">{identity}</div>
          <Link className={item} href="/#shops">Browse shops</Link>
          <Link className={item} href="/orders">My orders</Link>
          <Link className={item} href="/seller">Seller studio</Link>
          <button type="button" className={item} onClick={() => clerk.openUserProfile()}>Manage account</button>
          <button type="button" className={item + " text-orange-800"} onClick={() => void clerk.signOut({ redirectUrl: "/" })}>Sign out</button>
        </div>
      )}
    </div>
  );
}

export function AccountMenu({ home = false }: { home?: boolean }) {
  return process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ? <SessionMenu home={home} /> : <Link href="/sign-in">Sign in</Link>;
}

function ShopEntry() {
  const { isLoaded, user } = useUser();
  if (!isLoaded) return <span className="h-10 w-32 animate-pulse rounded-full bg-stone-100" />;
  return <Link href={user ? "/seller" : "/sign-in?role=seller"} className="inline-flex items-center gap-2 rounded-full bg-[#17473d] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#10362f]">
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M4 12v9h16v-9M2 9l3-6h14l3 6a3.33 3.33 0 0 1-6.66 0 3.34 3.34 0 0 1-6.68 0 3.33 3.33 0 0 1-6.66 0ZM10 21v-6h4v6" />
    </svg>
    {user ? "Seller studio" : "Sell with us"}
  </Link>;
}

export function SellerEntry() {
  return process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ? <ShopEntry /> : <Link href="/seller">Sell with us</Link>;
}
