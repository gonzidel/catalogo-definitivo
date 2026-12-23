"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { captureAttribution } from "@/lib/analytics/attribution";

/** Guarda UTM y los identificadores de clic de Meta y Google al entrar y al cambiar de página. */
export default function AttributionCapture() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();

  useEffect(() => {
    captureAttribution();
  }, [pathname, search]);

  return null;
}
