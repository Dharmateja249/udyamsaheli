import { trialSender } from "@/lib/whatsapp-trial";
import { SellerProfileClient } from "@/components/SellerProfileClient";

export default function SellerProfilePage() {
  return <SellerProfileClient inboundTrial={Boolean(trialSender())} />;
}
