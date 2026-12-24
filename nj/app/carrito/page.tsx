import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerUser } from "@/lib/supabase/server";
import { DASHBOARD_CART_PATH } from "@/lib/auth/login-flow";
import GuestCartClient from "./GuestCartClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Carrito — FYL Moda",
  robots: { index: false, follow: false },
};

export default async function GuestCartPage() {
  if (await getServerUser()) redirect(DASHBOARD_CART_PATH);
  return <GuestCartClient />;
}
