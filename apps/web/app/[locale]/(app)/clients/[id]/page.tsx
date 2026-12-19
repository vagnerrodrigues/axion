"use client";

import { useParams } from "next/navigation";
import { ClientDetail } from "@/components/desk/Clients";

export default function ClientPage() {
  const { id } = useParams<{ id: string }>();
  return <ClientDetail id={id} />;
}
