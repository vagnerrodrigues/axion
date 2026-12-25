"use client";

import { useParams } from "next/navigation";
import { StartPage } from "@/components/flow/Processes";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <StartPage id={id} />;
}
