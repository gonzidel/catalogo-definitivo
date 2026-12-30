import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  decideInformedCopy,
  evaluateInformedTotal,
  loadFreshInformedTotal,
  type NoticeRow,
} from "./informed-total";
import { resolveOrderAmounts } from "./order-amounts";

const ORDER = "order-1";
const codMessage = (amount: string) =>
  `Hola 👋 Tu pedido fue finalizado correctamente.\n\nEl total de tu pedido es de *${amount}* (solo productos).`;

const notice: NoticeRow = {
  id: "n1",
  order_id: ORDER,
  kind: "customer_closed_cod",
  message: codMessage("$50.000"),
  customer_name: "Clienta",
  customer_phone: "5491100000000",
  copied_at: "2026-12-30T12:00:00Z",
  dismissed_at: null,
  created_at: "2026-12-30T11:59:00Z",
};

const order = {
  id: ORDER,
  status: "closed",
  total_amount: 50000,
  notes: null,
  correo_shipping_cost: null,
  payment_confirmed_at: null,
  invoice_status: null,
};

/** Lo que la tarjeta tenía cargado: informado $50.000, actual $55.000. */
const shown = evaluateInformedTotal(
  [notice],
  resolveOrderAmounts(order, { realTotal: 55000 })
)!;

type Reply = { data: unknown; error: unknown };

/** Base simulada: cada tabla o RPC responde lo indicado. */
function fakeSupabase(replies: {
  order?: Reply;
  confirmed?: Reply;
  realTotal?: Reply;
  notices?: Reply;
}): SupabaseClient {
  const chain = (reply: Reply) => {
    const q: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "not"]) q[method] = () => q;
    q.maybeSingle = async () => reply;
    q.then = (resolve: (r: Reply) => unknown) => Promise.resolve(reply).then(resolve);
    return q;
  };
  return {
    from: (table: string) => {
      if (table === "orders") return chain(replies.order ?? { data: order, error: null });
      if (table === "admin_order_payment_pending")
        return chain(replies.confirmed ?? { data: [], error: null });
      return chain(replies.notices ?? { data: [notice], error: null });
    },
    rpc: async () => replies.realTotal ?? { data: 55000, error: null },
  } as unknown as SupabaseClient;
}

test("tarjeta: si el total sigue igual, copia el texto recién consultado", async () => {
  const fresh = await loadFreshInformedTotal(fakeSupabase({}), ORDER);
  const decision = decideInformedCopy(shown, fresh);
  assert.equal(decision.action, "copy");
  if (decision.action === "copy") {
    assert.match(decision.text, /\$55\.000/);
    assert.equal(decision.template.id, "n1");
  }
});

test("tarjeta: si la consulta falla, no hay texto para copiar", async () => {
  for (const replies of [
    { realTotal: { data: null, error: { message: "caído" } } },
    { confirmed: { data: null, error: { message: "caído" } } },
    { notices: { data: null, error: { message: "caído" } } },
    { order: { data: null, error: { message: "caído" } } },
  ]) {
    const fresh = await loadFreshInformedTotal(fakeSupabase(replies), ORDER);
    const decision = decideInformedCopy(shown, fresh);
    assert.equal(decision.action, "blocked", JSON.stringify(replies));
  }
});

test("tarjeta: si cambió una promo, muestra el total nuevo y no copia", async () => {
  const fresh = await loadFreshInformedTotal(
    fakeSupabase({ realTotal: { data: 61000, error: null } }),
    ORDER
  );
  const decision = decideInformedCopy(shown, fresh);
  assert.equal(decision.action, "changed");
  if (decision.action === "changed") {
    assert.equal(decision.informed?.current, 61000);
    assert.match(decision.informed?.updatedText ?? "", /\$61\.000/);
  }
});

test("tarjeta: si el total volvió al informado, no copia", async () => {
  const fresh = await loadFreshInformedTotal(
    fakeSupabase({ realTotal: { data: 50000, error: null } }),
    ORDER
  );
  const decision = decideInformedCopy(shown, fresh);
  assert.equal(decision.action, "changed");
  if (decision.action === "changed") assert.equal(decision.informed?.differs, false);
});
