"use client";

import { useParams } from "next/navigation";
import { FormPage } from "@/components/flow/form/Records";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <FormPage key={id} id={id} />;
}
