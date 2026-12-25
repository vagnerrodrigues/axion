"use client";

import { useParams } from "next/navigation";
import { TicketSummary } from "@/components/desk/TicketSummary";

export default function TicketSummaryPage() {
  const { id } = useParams<{ id: string }>();
  return <TicketSummary id={id} />;
}
