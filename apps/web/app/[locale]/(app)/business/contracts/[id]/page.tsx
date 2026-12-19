"use client";

import { useParams } from "next/navigation";
import { ContractStatement } from "@/components/business/Business";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <ContractStatement id={id} />;
}
