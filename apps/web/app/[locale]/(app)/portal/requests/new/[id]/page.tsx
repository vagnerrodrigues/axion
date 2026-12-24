"use client";

import { useParams } from "next/navigation";
import { PortalStart } from "@/components/requests/Requests";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <PortalStart id={id} />;
}
