"use client";

import { useParams } from "next/navigation";
import { PersonDetail } from "@/components/desk/People";

export default function ContactPage() {
  const { id } = useParams<{ id: string }>();
  return <PersonDetail id={id} />;
}
