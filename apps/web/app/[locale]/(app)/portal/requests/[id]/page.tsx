"use client";

import { useParams } from "next/navigation";
import { PortalCase } from "@/components/requests/Requests";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <PortalCase id={id} />;
}
