"use client";

import { useParams } from "next/navigation";
import { FillPage } from "@/components/flow/form/Records";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <FillPage key={id} id={id} />;
}
