"use client";

import { useParams } from "next/navigation";
import { PortalTicketView } from "@/components/portal/Portal";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <PortalTicketView id={id} />;
}
