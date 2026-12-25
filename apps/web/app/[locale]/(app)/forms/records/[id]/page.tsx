"use client";

import { useParams } from "next/navigation";
import { RecordPage } from "@/components/flow/form/Records";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <RecordPage key={id} id={id} />;
}
