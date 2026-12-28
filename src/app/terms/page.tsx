import Link from "next/link";

export default function TermsPage() {
  return (
    <main className="min-h-screen bg-[#FFFBF7] px-5 py-12 text-stone-800">
      <div className="mx-auto max-w-2xl space-y-5">
        <Link href="/" className="text-sm font-medium text-orange-700">
          ← Back to UdyamSaheli
        </Link>
        <h1 className="text-2xl font-bold text-stone-900">Terms of Use</h1>
        <p className="text-sm leading-relaxed text-stone-600">
          UdyamSaheli acts as an intermediary platform providing digital storefronts
          to connect independent women entrepreneurs with local customers.
        </p>
        <ul className="list-disc space-y-3 pl-5 text-sm leading-relaxed text-stone-600">
          <li>
            <strong>No Platform Payment Holding:</strong> UdyamSaheli does not
            hold, process, escrow, or refund payments. All UPI or cash on pickup or delivery
            payments occur directly between buyer and seller.
          </li>
          <li>
            <strong>Food Sellers &amp; FSSAI:</strong> Food, spice, and homemade
            bakery sellers display self-declared FSSAI registration details where
            applicable and remain solely responsible for food safety, hygiene,
            and allergen disclosure.
          </li>
          <li>
            <strong>Cancellations &amp; Disputes:</strong> Buyers may cancel
            pending orders before seller acceptance; accepted orders and any
            direct advance refunds are settled directly with the seller.
          </li>
          <li>
            <strong>Reporting, Moderation &amp; Takedown:</strong> Any user may
            report a storefront or work gallery photo using the{" "}
            <strong>Report shop</strong> button on a store page. Moderators may
            hide work gallery photos or deactivate storefronts that expose private
            home addresses, misrepresent products, or violate safety or legal
            standards.
          </li>
          <li>
            <strong>Intermediary Grievance Notice:</strong> To submit a takedown
            or grievance notice, email{" "}
            <span className="font-medium text-stone-800">
              grievance@udyamsaheli.in
            </span>{" "}
            with the storefront URL and a summary of the concern. See our{" "}
            <Link href="/privacy" className="font-medium text-orange-700 underline">
              Privacy Policy
            </Link>{" "}
            for data handling details.
          </li>
        </ul>
      </div>
    </main>
  );
}
