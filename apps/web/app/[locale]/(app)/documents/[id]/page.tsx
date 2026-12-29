"use client";

import { useParams } from "next/navigation";
import { SignDocument } from "@/components/sign/SignDocument";

export default function DocumentPage() {
  const { id } = useParams<{ id: string }>();
  return <SignDocument id={id} />;
}
