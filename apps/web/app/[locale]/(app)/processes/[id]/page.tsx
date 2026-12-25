"use client";

import { useParams } from "next/navigation";
import { FlowDetail } from "@/components/flow/FlowDetail";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <FlowDetail id={id} />;
}
