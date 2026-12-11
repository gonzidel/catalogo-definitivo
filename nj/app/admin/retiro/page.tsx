import { fetchOrdersInitial } from "@/lib/supabase/order-queries";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import KanbanBoard from "@/components/orders/KanbanBoard";

export const dynamic = "force-dynamic";

export default async function AdminRetiroPage() {
  const supabase = await createSupabaseServerClient();
  const initialOrders = await fetchOrdersInitial(supabase, "local_pickup");

  return (
    <div data-kanban-board-search="1" data-retiro-delete-active="1">
      <KanbanBoard initialOrders={initialOrders} scope="local_pickup" />
    </div>
  );
}
