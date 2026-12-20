"use client";

import { useParams } from "next/navigation";
import { ReleaseDetail } from "@/components/itsm/Releases";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <ReleaseDetail id={id} />;
}
