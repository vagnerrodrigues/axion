"use client";

import { useParams } from "next/navigation";
import { RunDetail } from "@/components/flow/Runs";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <RunDetail id={id} />;
}
