"use client";

import { useParams } from "next/navigation";
import { FormEditor } from "@/components/flow/form/Library";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <FormEditor key={id} id={id} />;
}
