import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildClosedOrderCodMessage,
  buildClosedOrderCorreoMessage,
  buildClosedOrderTransferMessage,
} from "./closed-order-messages";

test("el aviso de cierre muestra el total bajado a la decena", () => {
  const cod = buildClosedOrderCodMessage({ transporte: "Snaider", totalPedido: 48857 });
  const transfer = buildClosedOrderTransferMessage({ transporte: "Via Cargo", totalPedido: 86642.86 });
  const correo = buildClosedOrderCorreoMessage({ totalPedido: 86642.86, costoEnvio: 500 });

  assert.match(cod, /\$48\.850/);
  assert.doesNotMatch(cod, /\$48\.857/);
  assert.match(transfer, /\$86\.640/);
  assert.doesNotMatch(transfer, /\$86\.643/);
  assert.match(correo, /Productos: \*\$86\.640\*/);
  assert.match(correo, /Total a transferir: \$87\.140/);
});
