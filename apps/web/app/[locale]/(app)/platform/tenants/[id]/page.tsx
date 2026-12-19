"use client";

import { useParams } from "next/navigation";
import { TenantAdmin } from "@/components/platform/TenantAdmin";

export default function PlatformTenantPage() {
  const { id } = useParams<{ id: string }>();
  return <TenantAdmin id={id} />;
}
