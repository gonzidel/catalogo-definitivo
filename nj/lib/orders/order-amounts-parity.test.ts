import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as admin from "../../../admin/order-amounts.js";
import {
  evaluateClosedNotice,
  parseClosedNoticeAmounts,
  rewriteClosedNoticeAmounts,
} from "./closed-message-total";
import { evaluateInformedTotal, type NoticeRow } from "./informed-total";
import { resolveOrderAmounts, type OrderAmountsInput } from "./order-amounts";

const codMessage = (amount: string) =>
  `Hola 👋 Tu pedido fue finalizado correctamente.\n\nEl total de tu pedido es de *${amount}* (solo productos).`;
const correoMessage =
  "Productos: *$56,500*\nEnvío: *$13,300*\nTotal a transferir: $69,800*";

function order(overrides: Partial<OrderAmountsInput> = {}): OrderAmountsInput {
  return {
    status: "closed",
    total_amount: 0,
    notes: null,
    correo_shipping_cost: null,
    payment_confirmed_at: null,
    invoice_status: null,
    ...overrides,
  };
}

function notice(overrides: Partial<NoticeRow>): NoticeRow {
  return {
    id: "n",
    order_id: "o",
    kind: "customer_closed_cod",
    message: codMessage("$0"),
    customer_name: "Clienta de prueba",
    customer_phone: null,
    copied_at: null,
    dismissed_at: null,
    created_at: "2026-12-20T12:00:00Z",
    ...overrides,
  };
}

const sentNotice = (amount: string, at = "2026-12-21T12:00:00Z") =>
  notice({ message: codMessage(amount), copied_at: at, dismissed_at: at });

test("admin y NJ calculan los mismos montos", () => {
  const cases: [OrderAmountsInput, Parameters<typeof resolveOrderAmounts>[1]][] = [
    [order({ total_amount: 76400 }), { realTotal: 56500 }],
    [order({ total_amount: 76400, correo_shipping_cost: 13300 }), { realTotal: 56500 }],
    [order({ total_amount: 56500 }), { realTotal: null }],
    [order({ total_amount: 56500 }), {}],
    [order({ total_amount: 100000, payment_confirmed_at: "2026-12-01" }), { realTotal: 90000 }],
    [order({ total_amount: 100000 }), { paymentConfirmed: true }],
    [order({ total_amount: 100000, invoice_status: "approved" }), {}],
    [order({ total_amount: 100000, status: "sent" }), {}],
    [order({ total_amount: 100000, notes: '{"local_pickup_fulfilled_at":"2026-12-01"}' }), {}],
  ];
  for (const [input, evidence] of cases) {
    assert.deepEqual(admin.resolveOrderAmounts(input, evidence), resolveOrderAmounts(input, evidence));
  }
});

for (const [orderNumber, informed, current] of [
  ["A60592", "$177,100", 208400],
  ["A60573", "$37,000", 74600],
  ["A60379", "$252,200", 304200],
] as const) {
  test(`${orderNumber}: avisa que el total cambió desde lo informado, antes de despachar`, () => {
    const amounts = resolveOrderAmounts(order({ total_amount: current }), { realTotal: current });
    const rows = [sentNotice(informed)];
    const status = evaluateInformedTotal(rows, amounts);
    assert.ok(status?.differs);
    assert.equal(status.informed, Number(informed.replace(/\D/g, "")));
    assert.equal(status.current, current);
    assert.equal(parseClosedNoticeAmounts(status.updatedText!, "customer_closed_cod")?.total, current);
    assert.deepEqual(admin.evaluateInformedTotal(rows, amounts), status);

    const copied = notice({
      message: status.updatedText!,
      copied_at: "2026-12-30T15:00:00Z",
      dismissed_at: "2026-12-30T15:00:00Z",
      created_at: "2026-12-30T15:00:00Z",
    });
    assert.equal(evaluateInformedTotal([...rows, copied], amounts)?.differs, false);
  });
}

test("un reloj de PC atrasado no deja como vigente el aviso viejo", () => {
  const amounts = resolveOrderAmounts(order({ total_amount: 74600 }), { realTotal: 74600 });
  const copied = sentNotice("$74,600", "2026-12-20T00:00:00Z");
  copied.created_at = "2026-12-30T15:00:00Z";
  assert.equal(evaluateInformedTotal([sentNotice("$37,000"), copied], amounts)?.differs, false);
});

test("descartar sin copiar no cuenta como informado; lo ya retirado no avisa", () => {
  const amounts = resolveOrderAmounts(order({ total_amount: 74600 }), { realTotal: 74600 });
  const dismissed = notice({ message: codMessage("$37,000"), dismissed_at: "2026-12-21T12:00:00Z" });
  assert.equal(evaluateInformedTotal([dismissed], amounts), null);

  const delivered = resolveOrderAmounts(
    order({ total_amount: 74600, notes: '{"local_pickup_fulfilled_at":"2026-12-29"}' }),
    {}
  );
  assert.equal(evaluateInformedTotal([sentNotice("$37,000")], delivered), null);
});

test("A60607: el aviso guardado sale con el total real, no con $221.800", () => {
  const evaluation = evaluateClosedNotice(
    { message: codMessage("$221,800"), kind: "customer_closed_transfer" },
    {
      status: "closed",
      cardTotal: 293800,
      notes: null,
      correoShippingCost: null,
      canonicalTotal: 293800,
    }
  );
  assert.ok(evaluation.ok);
  assert.equal(evaluation.previous.total, 221800);
  assert.equal(evaluation.current.total, 293800);
  assert.match(evaluation.text, /\*\$293,800\*/);
});

test("A60694: sin total real no se copia; con total real da 56.500 + 13.300", () => {
  const data = {
    status: "closed",
    cardTotal: 76400,
    notes: null,
    correoShippingCost: 13300,
  };
  const message = { message: correoMessage, kind: "customer_closed_correo" };
  assert.equal(evaluateClosedNotice(message, { ...data, canonicalTotal: null }).ok, false);

  const evaluation = evaluateClosedNotice(message, { ...data, canonicalTotal: 56500 });
  assert.ok(evaluation.ok);
  assert.deepEqual(evaluation.current, { products: 56500, shipping: 13300, total: 69800 });
  assert.ok(evaluation.warnings.some((w) => w.includes("La tarjeta muestra")));
  assert.equal(
    rewriteClosedNoticeAmounts(correoMessage, evaluation.current),
    admin.rewriteClosedNoticeAmounts(correoMessage, evaluation.current)
  );
});

test("envío de Correo que no termina en 0: al copiar el aviso nuevo deja de avisar", () => {
  const amounts = resolveOrderAmounts(
    order({ total_amount: 24000, correo_shipping_cost: 7513 }),
    { realTotal: 24000 }
  );
  const kind = "customer_closed_correo";
  const old = notice({
    kind,
    message: "Productos: *$16,000*\nEnvío: *$7,513*\nTotal a transferir: $23,513*",
    copied_at: "2026-12-30T12:00:00Z",
    dismissed_at: "2026-12-30T12:00:00Z",
  });
  const status = evaluateInformedTotal([old], amounts);
  assert.ok(status?.differs);

  const copied = notice({
    kind,
    message: status.updatedText!,
    copied_at: "2026-12-30T15:00:00Z",
    dismissed_at: "2026-12-30T15:00:00Z",
    created_at: "2026-12-30T15:00:00Z",
  });
  for (const evaluate of [evaluateInformedTotal, admin.evaluateInformedTotal]) {
    const after = evaluate([old, copied], amounts);
    assert.equal(after?.differs, false);
    assert.equal(after?.informed, 31513);
  }
});

test("enviado: decide el estado; vale el total registrado más el envío de Correo", () => {
  for (const status of ["sent", "devolución"]) {
    const input = order({ status, total_amount: 343800, correo_shipping_cost: 7513 });
    for (const resolve of [resolveOrderAmounts, admin.resolveOrderAmounts]) {
      const amounts = resolve(input, {});
      assert.equal(amounts.products, 343800);
      assert.equal(amounts.total, 351313);
    }
  }
  assert.equal(admin.resolveOrderAmounts({ ...order({ status: "sent" }), total_amount: "201666.67" }).total, 201660);
});

test("el rótulo, el ticket y el detalle de Enviados usan la regla de montos, sin tablas nuevas", () => {
  const source = readFileSync(new URL("../../../admin/sent-orders.js", import.meta.url), "utf8");
  assert.equal(source.match(/registeredSentAmounts\(order\)/g)?.length, 4);
  assert.doesNotMatch(source, /order_price_locks|rpc_order_promo_detail/);
});
