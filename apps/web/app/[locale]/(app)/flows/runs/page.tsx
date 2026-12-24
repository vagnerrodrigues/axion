import { Suspense } from "react";
import { RunsPage } from "@/components/flow/Runs";

export default function Page() {
  return <Suspense><RunsPage /></Suspense>;
}
