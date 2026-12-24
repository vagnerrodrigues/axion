"use client";

import { useParams } from "next/navigation";
import { FlowEditor } from "@/components/flow/editor/FlowEditor";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <FlowEditor id={id} />;
}
