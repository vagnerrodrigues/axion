"use client";

import { useParams } from "next/navigation";
import { PortalArticle } from "@/components/portal/PortalKnowledge";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <PortalArticle id={id} />;
}
