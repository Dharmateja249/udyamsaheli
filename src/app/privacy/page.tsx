import Link from "next/link";

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-[#FFFBF7] px-5 py-12 text-stone-800">
      <div className="mx-auto max-w-2xl space-y-5">
        <Link href="/" className="text-sm font-medium text-orange-700">
          ← Back to UdyamSaheli
        </Link>
        <h1 className="text-2xl font-bold text-stone-900">Privacy Policy</h1>
        <p className="text-sm leading-relaxed text-stone-600">
          UdyamSaheli collects only the information needed to publish local
          storefronts safely and coordinate pickup and seller-arranged delivery.
        </p>
        <ul className="list-disc space-y-3 pl-5 text-sm leading-relaxed text-stone-600">
          <li>
            <strong>Buyer Phone Consent:</strong> We save the mobile number you enter
            with each order and share it with that shop’s seller to coordinate pickup or delivery.
            This number is not verified by OTP or added to your sign-in details.
          </li>
          <li>
            <strong>Delivery address:</strong> For delivery, the seller sees your PIN code and delivery fee
            when you order. Your full delivery address becomes available to the seller after acceptance
            and stays hidden on cancelled orders.
          </li>
          <li>
            <strong>Seller Address Privacy:</strong> Home-based sellers display
            only their locality and pincode publicly; exact pickup addresses,
            landmarks, and WhatsApp numbers remain hidden until the seller
            accepts an order. Sellers are advised to avoid house numbers,
            nameplates, or street signs in uploaded gallery photos.
          </li>
          <li>
            <strong>Image EXIF Stripping &amp; Opaque Storage:</strong> Uploaded
            cover, product, and work gallery images are re-encoded server-side to
            strip EXIF/GPS metadata and stored under opaque, non-identifying
            folder keys.
          </li>
          <li>
            <strong>Safety Reports &amp; Account Deletion:</strong> Safety report
            submissions retain the reporter identifier and reason strictly for
            moderation review and duplicate prevention (never displayed publicly).
            Account deletion deactivates the storefront and clears phone and
            WhatsApp fields. For privacy or grievance requests, contact{" "}
            <span className="font-medium text-stone-800">
              grievance@udyamsaheli.in
            </span>{" "}
            or review our{" "}
            <Link href="/terms" className="font-medium text-orange-700 underline">
              Terms of Use
            </Link>
            .
          </li>
        </ul>
      </div>
    </main>
  );
}
