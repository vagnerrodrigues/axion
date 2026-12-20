"use client";

import { useParams } from "next/navigation";
import { ProblemDetail } from "@/components/itsm/Problems";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <ProblemDetail id={id} />;
}
