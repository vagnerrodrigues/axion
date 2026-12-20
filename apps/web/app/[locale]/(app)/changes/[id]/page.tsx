"use client";

import { useParams } from "next/navigation";
import { ChangeDetail } from "@/components/itsm/Changes";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <ChangeDetail id={id} />;
}
