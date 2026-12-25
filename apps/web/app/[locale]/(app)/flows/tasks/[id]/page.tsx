"use client";

import { useParams } from "next/navigation";
import { TaskPage } from "@/components/flow/Processes";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <TaskPage id={id} />;
}
