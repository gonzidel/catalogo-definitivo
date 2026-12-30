// closed-orders.js - Módulo de gestión de pedidos cerrados

import { qzConnect } from "./qz-printing.js?v=m260607";
import {
  canonicalizeTransportName,
  normalizeTransportKey,
} from "../scripts/transport-canonical.js";
import { isClosedOrderFromLocalZoneWithShipping } from "../scripts/local-zone-helpers.js";
import { parseARSNumber, resolveOrderItemUnitPrice } from "../scripts/utils/price.js?v=m260607";
import { formatDniDisplay } from "../scripts/utils/dni.js?v=m260607";
import {
  buildCustomerLabelNamePoolDetailed,
  formatPersonDisplayName,
  getOrderActiveLabelButtonIndex,
  getOrderLabelDisplayName,
  getPendingLabelNameEntry,
  normalizeLabelNameCompare,
} from "../scripts/utils/label-names.js?v=m260607";
import {
  computeOrderItemsPromoDiscount,
  floorOrderTotalAr,
  getActiveOrderItems,
  isRetiroBoardOrderForLegacyPedidos,
  parseClosedOrderPricingExtras,
  sumOrderItemQuantities,
} from "./orders-domain.js?v=m261224";
import {
  closeLockDate,
  closeLockPromotions,
  evaluateInformedTotal,
  loadCloseLocks,
  loadOrderAmountsEvidence,
  resolveOrderAmounts,
} from "./order-amounts.js?v=m261230";
import {
  confirmDispatchTotal,
  copyUpdatedNotice,
  informedTotalHtml,
  loadClosedNotices,
} from "./informed-total.js?v=m261230";

const TIMEZONE_BUENOS_AIRES = "America/Argentina/Buenos_Aires";

let supabase = null;
let orders = [];
let scheduledTransports = [];
let currentSearch = '';
let searchDebounce = null;
let currentAdminUser = null;
let realtimeSubscription = null;
let isRealtimeSubscribed = false;
const closedOrdersVariantPriceMap = new Map(); // variant_id -> price de catálogo (raw)

/**
 * Label de transporte (compat). El filtro de Retiro ya no usa el nombre:
 * solo kanban_scope / caja / deferred / fulfilled.
 */
function transportLabelForRetiroFilter(order) {
  const customer = Array.isArray(order?.customers)
    ? (order.customers[0] || {})
    : (order?.customers && typeof order.customers === "object" ? order.customers : {});
  const transportId = String(
    order?.transport_id || customer?.transport_id || ""
  ).trim();
  if (!transportId) return "";
  const transport = scheduledTransports.find((t) => String(t.id) === transportId);
  return canonicalizeTransportName(transport?.name || "") || "";
}

/** Cerrados de envío solamente: excluye tablero Retiro (Apartados / cobro local). */
function excludeRetiroBoardOrdersFromClosedList(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (order) => !isRetiroBoardOrderForLegacyPedidos(order, transportLabelForRetiroFilter(order))
  );
}

/** Pedido bloqueado hasta confirmar pago o costo Correo (migración 320). */
function requiresPaymentConfirmation(order) {
  const status = order?.closed_fulfillment_status;
  return (
    status === "awaiting_payment" ||
    status === "awaiting_correo_cost" ||
    status === "awaiting_customer_message"
  );
}

function canFinalizeClosedOrder(order) {
  if (!order) return false;
  if (requiresPaymentConfirmation(order) && !order.payment_confirmed_at) {
    return false;
  }
  return true;
}

function getFulfillmentBlockMessage(order, transportName) {
  const status = order?.closed_fulfillment_status;
  const canon = canonicalizeTransportName(transportName || "");
  if (status === "awaiting_correo_cost") {
    return "Correo Argentino — falta registrar costo de envío. Usá el botón Correo del header.";
  }
  if (status === "awaiting_payment" || status === "awaiting_customer_message") {
    if (canon === "Correo Argentino") {
      return "Correo Argentino — falta confirmación de pago en el panel Pagos del Kanban.";
    }
    return "Falta confirmación de pago en el panel Pagos del Kanban.";
  }
  return "";
}

/** Transportes con contra reembolso por defecto (migración 320). */
const COD_TRANSPORT_CANONICAL = new Set(["MyM", "SEDE", "Expreso Norte"]);

const ORDER_PAYMENT_METHOD = {
  CONTRA_REEMBOLSO: "Contra Reembolso",
  PAGADO: "Pagado",
};

function isCodTransportName(transportName) {
  return COD_TRANSPORT_CANONICAL.has(canonicalizeTransportName(transportName || ""));
}

function isPagadoPaymentMethod(value) {
  const key = String(value || "").trim().toLowerCase();
  return key === "pagado" || key === "pago" || key === "transferencia" || key === "transferencia bancaria";
}

function getClosedOrderPaymentLabel(order, transportName) {
  const pm = String(order?.payment_method || "").trim();
  if (isPagadoPaymentMethod(pm)) return ORDER_PAYMENT_METHOD.PAGADO;
  if (requiresPaymentConfirmation(order)) return ORDER_PAYMENT_METHOD.PAGADO;
  if (isCodTransportName(transportName)) return ORDER_PAYMENT_METHOD.CONTRA_REEMBOLSO;
  return pm || "Sin especificar";
}

function canSwitchCodToPagado(order, transportName) {
  if (!isCodTransportName(transportName)) return false;
  if (requiresPaymentConfirmation(order)) return false;
  if (isPagadoPaymentMethod(order?.payment_method) && order?.payment_confirmed_at) {
    return false;
  }
  return getClosedOrderPaymentLabel(order, transportName) === ORDER_PAYMENT_METHOD.CONTRA_REEMBOLSO;
}

async function handleSwitchCodToPagado(orderId) {
  const order = orders.find((o) => o.id === orderId);
  if (!order) {
    alert("Pedido no encontrado.");
    return;
  }

  if (!confirm("¿Cambiar el método de pago a Pagado?")) {
    return;
  }

  const persist = confirm(
    "¿Conservar este cambio para futuros pedidos de la clienta?\n\n" +
      "• Aceptar = conservar (mismo protocolo que Via Cargo; el mensaje seguirá nombrando el transporte asignado)\n" +
      "• Cancelar = solo para este envío (queda listo para finalizar sin panel Pagos)"
  );

  if (!supabase) supabase = await getSupabase();
  if (!supabase) {
    alert("No se pudo conectar con la base de datos.");
    return;
  }

  try {
    const { error } = await supabase.rpc("rpc_switch_cod_order_to_pagado", {
      p_order_id: orderId,
      p_persist: persist,
    });
    if (error) throw error;
    alert(
      persist
        ? "Pago cambiado a Pagado y conservado para la clienta. Seguí el flujo en la campana y panel Pagos del Kanban."
        : "Pago cambiado a Pagado solo para este envío. Ya podés finalizar el pedido."
    );
    await loadClosedOrders();
  } catch (err) {
    console.error(err);
    alert(err.message || "No se pudo cambiar el método de pago.");
  }
}

// Función para obtener supabase
async function getSupabase() {
  if (supabase) return supabase;
  if (window.supabase) {
    supabase = window.supabase;
    return supabase;
  }

  let attempts = 0;
  const maxAttempts = 50;
  while (!window.supabase && attempts < maxAttempts) {
    await new Promise(resolve => setTimeout(resolve, 100));
    attempts++;
  }

  if (window.supabase) {
    supabase = window.supabase;
    return supabase;
  }

  try {
    const module = await import("../scripts/supabase-client.js?v=m260607");
    supabase = module.supabase || window.supabase;
    if (supabase && !window.supabase) {
      window.supabase = supabase;
    }
    return supabase;
  } catch (error) {
    console.error("❌ Error importando supabase-client:", error);
    return null;
  }
}

// Función para verificar autenticación de admin
async function verifyAdminAuth() {
  try {
    if (!supabase) {
      supabase = await getSupabase();
    }
    if (!supabase) return false;

    const { data: { user }, error } = await supabase.auth.getUser();
    if (error || !user) return false;

    const { data: adminRow, error: adminError } = await supabase
      .from("admins")
      .select("user_id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (adminError || !adminRow) return false;

    currentAdminUser = user;
    return true;
  } catch (error) {
    console.error("❌ Error en verifyAdminAuth:", error);
    return false;
  }
}

// Función para formatear moneda
function formatCurrency(value) {
  const amount = parseARSNumber(value);
  return `$${amount.toLocaleString("es-AR")}`;
}

function getClosedOrderUnitPrice(item) {
  const variantId = item?.variant_id != null ? String(item.variant_id).trim() : "";
  const variantPrice = variantId ? closedOrdersVariantPriceMap.get(variantId) : null;
  return resolveOrderItemUnitPrice(item?.price_snapshot, variantPrice);
}

// GZ: conexión vía qz-printing.js

// Nombre de impresora ya resuelto (TSC / POS-80). Evita pedirle la lista de impresoras
// al agente local en cada impresión. Se limpia ante cualquier error de impresión.
const PRINTER_NAME_CACHE_TTL_MS = 5 * 60 * 1000;
const printerNameCache = new Map();

function clearPrinterNameCache() {
  printerNameCache.clear();
}

async function resolvePrinterName(cacheKey, matchers, notFoundMessage) {
  const cached = printerNameCache.get(cacheKey);
  if (cached && Date.now() - cached.at < PRINTER_NAME_CACHE_TTL_MS) {
    return cached.name;
  }

  const printers = await qz.printers.find();
  console.log("🖨️ Impresoras disponibles:", printers);

  let printerName = null;
  for (const matcher of matchers) {
    printerName = printers.find((p) => matcher.test(p));
    if (printerName) break;
  }

  if (!printerName) {
    console.error(`❌ No se encontró la impresora ${cacheKey} en la lista:`, printers);
    throw new Error(notFoundMessage);
  }

  console.log(`✅ Impresora ${cacheKey} seleccionada:`, printerName);
  printerNameCache.set(cacheKey, { name: printerName, at: Date.now() });
  return printerName;
}

async function qzGetPrinterConfigTsc() {
  await qzConnect();

  // Buscar cualquier impresora que tenga "tsc" o "te210" en el nombre
  const printerName = await resolvePrinterName(
    "TSC",
    [/tsc/i, /te210/i],
    "No se encontró una impresora TSC en la lista del agente de impresión. " +
      "Verificá que la TSC TE210 aparezca en Impresoras de Windows."
  );
  return qz.configs.create(printerName);
}

async function qzGetPrinterConfig() {
  try {
    const printerName = await qz.printers.getDefault();
    console.log("✅ Impresora por defecto:", printerName);
    const config = qz.configs.create(printerName);
    return config;
  } catch (error) {
    console.error("❌ Error obteniendo impresora:", error);
    throw error;
  }
}

/**
 * Obtiene la configuración de la impresora POS-80 específicamente para tickets
 * @returns {Promise<Object>} Configuración de QZ para la impresora POS-80
 */
async function qzGetPrinterConfigPos80() {
  await qzConnect();

  // Buscar impresora POS-80 (case-insensitive, busca "pos-80" o "pos80")
  const printerName = await resolvePrinterName(
    "POS-80",
    [/pos-80/i, /pos80/i],
    "No se encontró la impresora POS-80 en la lista del agente de impresión. " +
      "Verificá que la POS-80 aparezca en Impresoras de Windows."
  );
  return qz.configs.create(printerName);
}

// ============================================================================
// Funciones helper para formateo de tickets
// ============================================================================

const TICKET_WIDTH = 42;

/**
 * Convierte un valor a string de forma segura
 * @param {any} text - Valor a convertir
 * @returns {string}
 */
function toStr(text) {
  return (text === null || text === undefined) ? "" : text.toString();
}

/**
 * Rellena texto a la derecha hasta el ancho especificado
 * @param {string} text - Texto a rellenar
 * @param {number} width - Ancho deseado
 * @returns {string}
 */
function padRight(text, width) {
  text = toStr(text);
  if (width <= 0) return "";
  if (text.length >= width) {
    return text.slice(0, width);
  }
  return text + " ".repeat(width - text.length);
}

/**
 * Rellena texto a la izquierda hasta el ancho especificado
 * @param {string} text - Texto a rellenar
 * @param {number} width - Ancho deseado
 * @returns {string}
 */
function padLeft(text, width) {
  text = toStr(text);
  if (width <= 0) return "";
  if (text.length >= width) {
    return text.slice(0, width);
  }
  return " ".repeat(width - text.length) + text;
}

/**
 * Centra texto en el ancho especificado
 * @param {string} text - Texto a centrar
 * @param {number} width - Ancho deseado (por defecto TICKET_WIDTH)
 * @returns {string}
 */
function center(text, width = TICKET_WIDTH) {
  text = toStr(text);
  if (width <= 0) return "";
  if (text.length >= width) {
    return text.slice(0, width);
  }
  const left = Math.floor((width - text.length) / 2);
  return " ".repeat(left) + text;
}

// ============================================================================
// Generación de TSPL para rótulos de envío
// ============================================================================

/** Monto del pedido para rótulo: 7 dígitos con cero a la izquierda (ej. 210500 → 0210500). */
function formatShippingLabelCodAmount(total) {
  const value = Math.round(Math.abs(parseARSNumber(total) || 0));
  return String(value).padStart(7, "0");
}

function buildTsplShippingLabel(shippingLabel, packageNumber = 1, totalPackages = 1) {
  const clean = (v) =>
    (v ?? "")
      .toString()
      .replace(/[\r\n]+/g, " ")
      .replace(/"/g, "'");

  const fullName = clean(shippingLabel.fullName).toUpperCase(); // Convertir a mayúsculas
  const address = clean(shippingLabel.address);
  const locality = clean(shippingLabel.locality);
  const province = clean(shippingLabel.province);
  const phone = clean(shippingLabel.phone);
  const carrier = clean(shippingLabel.carrier);
  const itemsCount = clean(shippingLabel.itemsCount);
  const amount = clean(shippingLabel.amount);
  const paymentMethod = clean(shippingLabel.paymentMethod || '');
  const packagesText = totalPackages > 1 ? `${packageNumber} / ${totalPackages}` : "1";

  // Dividir nombre en dos líneas si es muy largo (con tamaño 2.55 caben ~25-28 caracteres)
  let nameLine1 = fullName;
  let nameLine2 = "";
  if (fullName.length > 28) {
    // Buscar el último espacio antes del carácter 28 para dividir en una palabra completa
    const cutPoint = fullName.lastIndexOf(" ", 28);
    if (cutPoint > 0) {
      nameLine1 = fullName.slice(0, cutPoint);
      nameLine2 = fullName.slice(cutPoint + 1);
    } else {
      // Si no hay espacio, cortar en el carácter 28
      nameLine1 = fullName.slice(0, 28);
      nameLine2 = fullName.slice(28);
    }
  }

  // Dividir dirección en dos líneas si es muy larga (con tamaño doble caben ~20-22 caracteres)
  let addressLine1 = address;
  let addressLine2 = "";
  if (address.length > 22) {
    // Buscar el último espacio antes del carácter 22 para dividir en una palabra completa
    const cutPoint = address.lastIndexOf(" ", 22);
    if (cutPoint > 0) {
      addressLine1 = address.slice(0, cutPoint);
      addressLine2 = address.slice(cutPoint + 1);
    } else {
      // Si no hay espacio, cortar en el carácter 22
      addressLine1 = address.slice(0, 22);
      addressLine2 = address.slice(22);
    }
  }

  const lines = [
    'SIZE 98 mm, 80 mm',
    'GAP 3 mm, 0 mm',
    'DIRECTION 1',
    'REFERENCE 0,0',
    'CLS',
  ];

  // Nombre - primera línea (siempre) - usando fuente 3
  let currentY = 30;
  lines.push(`TEXT 20,${currentY},"3",0,2.0,2.0,"${nameLine1}"`);

  // Nombre - segunda línea (si existe)
  if (nameLine2) {
    currentY += 40; // Espacio para la segunda línea con tamaño 2.0
    lines.push(`TEXT 20,${currentY},"3",0,2.0,2.0,"${nameLine2}"`);
    currentY += 40; // Avanzar después de la segunda línea
  } else {
    currentY += 40; // Si solo hay una línea, avanzar igual
  }

  // Dirección - primera línea (siempre)
  // Espacio después del nombre
  currentY += 20;
  lines.push(`TEXT 20,${currentY},"3",0,2,2,"${addressLine1}"`);

  // Dirección - segunda línea (si existe)
  if (addressLine2) {
    currentY += 45; // Espacio para la segunda línea con tamaño doble
    lines.push(`TEXT 20,${currentY},"3",0,2,2,"${addressLine2}"`);
    currentY += 45; // Avanzar después de la segunda línea
  } else {
    currentY += 45; // Si solo hay una línea, avanzar igual
  }

  // Línea horizontal después de la dirección (usando guiones)
  currentY += 10; // Espacio pequeño antes de la línea
  const lineDashes = "-".repeat(50); // Crear línea con guiones (ajustar cantidad según necesidad)
  lines.push(`TEXT 20,${currentY},"1",0,1,1,"${lineDashes}"`);
  currentY += 15; // Espacio después de la línea

  // Localidad y provincia (altura objetivo: 5mm)
  currentY += 10; // Espacio adicional después de línea
  // Construir texto de localidad y provincia
  const cityProvText = `${locality} - ${province}`;
  lines.push(`TEXT 20,${currentY},"2",0,2.5,2.5,"${cityProvText}"`);

  // Teléfono - con mismo tamaño que localidad
  currentY += 50; // Espacio entre localidad y teléfono (aumentado para evitar superposición con tamaño 2.5)
  lines.push(`TEXT 20,${currentY},"2",0,2.5,2.5,"Tel: ${phone}"`);

  // Línea horizontal después del teléfono (usando guiones)
  currentY += 40; // Espacio más grande antes de la línea para no atravesar el teléfono
  const lineDashes2 = "-".repeat(50); // Crear línea con guiones
  lines.push(`TEXT 20,${currentY},"1",0,1,1,"${lineDashes2}"`);
  currentY += 15; // Espacio después de la línea

  // Transporte - espacio doble debajo del teléfono, mismo tamaño
  currentY += 75; // Espacio después de la línea (ajustado desde 100)
  lines.push(`TEXT 20,${currentY},"2",0,2.5,2.5,"Transporte: ${carrier}"`);

  // Productos - mismo tamaño que transporte, teléfono y localidad
  currentY += 50; // Espacio después del transporte
  lines.push(`TEXT 20,${currentY},"2",0,2.5,2.5,"Productos: ${itemsCount}"`);

  // Cod (en línea separada)
  currentY += 50; // Espacio después de productos
  lines.push(`TEXT 20,${currentY},"2",0,2.5,2.5,"Cod: ${amount}"`);

  // Paquetes - 2 espacios después del total
  currentY += 100; // Espacio doble (50 * 2) después del total
  lines.push(`TEXT 20,${currentY},"2",0,2.5,2.5,"Paquetes: ${packagesText}"`);

  // Remitente en esquina inferior derecha (letra más pequeña)
  // Etiqueta es 98mm x 80mm, posición aproximada en puntos (203 dpi ≈ 8 dots/mm)
  // Ancho: 98mm * 8 = 784 puntos, Alto: 80mm * 8 = 640 puntos
  const remitenteX = 550; // Posición X para alinear a la derecha (con margen)
  const remitenteY = 550; // Posición Y en la parte inferior (con margen)

  // Método de pago arriba de Rte. (sin etiqueta, solo el método, en mayúsculas y letra más grande)
  if (paymentMethod) {
    const paymentMethodUpper = paymentMethod.toUpperCase();

    // Si es "Contra Reembolso", dividir en dos líneas
    if (paymentMethodUpper.includes("CONTRA") && paymentMethodUpper.includes("REEMBOLSO")) {
      // Dividir "CONTRA REEMBOLSO" en dos líneas con más separación
      const contraY = remitenteY - 100; // Más arriba para no tapar Rte. y separar de REEMBOLSO
      const reembolsoY = remitenteY - 45; // Más separado de CONTRA
      lines.push(`TEXT ${remitenteX},${contraY},"2",0,2.2,2.2,"CONTRA"`);
      lines.push(`TEXT ${remitenteX},${reembolsoY},"2",0,2.2,2.2,"REEMBOLSO"`);
    } else {
      // Para otros métodos de pago, mostrar en una sola línea
      lines.push(`TEXT ${remitenteX},${remitenteY - 80},"3",0,2.0,2.0,"${paymentMethodUpper}"`);
    }
  }

  lines.push(`TEXT ${remitenteX},${remitenteY},"1",0,1,1,"Rte. FyL Moda"`);
  lines.push(`TEXT ${remitenteX},${remitenteY + 25},"1",0,1,1,"Av. Alberdi 1099"`);
  lines.push(`TEXT ${remitenteX},${remitenteY + 50},"1",0,1,1,"Resistencia - Chaco"`);

  // Imprimir
  lines.push('PRINT 1');

  // IMPORTANTE: unir con \r\n y terminar en \r\n
  return lines.join('\r\n') + '\r\n';
}

async function debugTscRawPrint() {
  try {
    await qzConnect();
    const cfg = await qzGetPrinterConfigTsc();

    const lines = [
      'SIZE 100 mm, 50 mm',
      'GAP 3 mm, 0',
      'DIRECTION 1',
      'REFERENCE 0,0',
      'CLS',
      'TEXT 40,40,"3",0,1,1,"TEST TSC"',
      'PRINT 1,1'
    ];

    // IMPORTANTE: unir con \r\n y terminar en \r\n
    const tspl = lines.join('\r\n') + '\r\n';

    console.log('📄 TSPL de prueba enviado a TSC:');
    console.log(tspl.split('\r\n'));

    console.log("[QZ] print requested");
    await qz.print(cfg, [{
      type: 'raw',
      format: 'command',
      data: tspl
    }]);

    console.log('✅ Prueba enviada a TSC correctamente');
  } catch (err) {
    console.error('❌ Error en debugTscRawPrint:', err);
    alert('Error imprimiendo prueba en TSC: ' + err.message);
  }
}

async function printTscShippingLabel(shippingLabel, copies = 1) {
  copies = parseInt(copies, 10);
  if (!copies || copies < 1) {
    console.warn("⚠️ Cantidad de copias inválida:", copies);
    return false;
  }

  try {
    await qzConnect();

    const cfg = await qzGetPrinterConfigTsc();

    const jobs = [];
    for (let i = 0; i < copies; i++) {
      // Generar TSPL para cada paquete con su número correspondiente
      const packageNumber = i + 1;
      const tspl = buildTsplShippingLabel(shippingLabel, packageNumber, copies);

      if (i === 0) {
        console.log("📄 TSPL generado (primeras líneas):");
        console.log(tspl.split('\r\n').slice(0, 10));
      }

      jobs.push({
        type: "raw",
        format: "command",
        data: tspl,
      });
    }

    console.log(`🖨️ Enviando ${copies} trabajo(s) de impresión a TSC...`);
    console.log("[QZ] print requested");
    await qz.print(cfg, jobs);
    console.log(`✅ ${copies} rótulo(s) enviado(s) a la impresora TSC`);
    return true;
  } catch (err) {
    clearPrinterNameCache();
    console.error("❌ Error imprimiendo rótulo TSC:", err);
    console.error("❌ Detalles del error:", {
      message: err.message,
      stack: err.stack,
      name: err.name
    });
    
    // Mensaje de error más claro
    let errorMessage = "No se pudo imprimir el rótulo en la impresora TSC.\n\n";
    
    if (err.message && err.message.includes("GZ")) {
      errorMessage += err.message + "\n\n";
      errorMessage += "Verificá que el ícono de GZ aparezca en la bandeja del sistema, recargá esta página y volvé a intentar.";
    } else {
      errorMessage += "Error: " + (err.message || 'Error desconocido');
    }
    
    alert(errorMessage);
    return false;
  }
}

async function resolveOrderLabelIdentity(orderId) {
  if (!supabase) supabase = await getSupabase();
  if (!supabase) throw new Error("No se pudo conectar con la base de datos");

  const { data, error } = await supabase.rpc("rpc_resolve_order_label_identity", {
    p_order_id: orderId,
  });

  if (error) throw error;
  if (!data?.success) {
    throw new Error(data?.message || "No se pudo resolver el nombre del rótulo");
  }

  return data;
}

function applyLabelIdentityToOrder(order, identity) {
  if (!order || !identity) return;
  order.label_customer_name = identity.customer_name || order.label_customer_name;
  order.label_customer_dni = identity.customer_dni || order.label_customer_dni || "";
}

function orderLabelNeedsDniResolve(order) {
  const preselected = String(order?.label_customer_name || "").trim();
  if (!preselected) return true;

  const preselectedDni = String(order?.label_customer_dni || "").trim();
  if (preselectedDni) return false;

  const customer = normalizeOrderCustomerRecord(order);
  const pool = buildCustomerLabelNamePoolDetailed(customer);
  return pool.some((entry) => String(entry?.dni || "").trim().length > 0);
}

async function prepareOrderShippingLabel(orderId) {
  const order = orders.find((o) => o.id === orderId);
  if (!order) throw new Error("Pedido no encontrado.");

  if (!orderLabelNeedsDniResolve(order)) {
    return await prepareShippingLabelFromOrder(order);
  }

  const identity = await resolveOrderLabelIdentity(orderId);
  applyLabelIdentityToOrder(order, identity);
  refreshOrderCardLabelNameUI(orderId);
  return await prepareShippingLabelFromOrder(order);
}

async function prepareShippingLabelFromOrder(order) {
  let customer = {};
  if (Array.isArray(order.customers)) {
    customer = order.customers[0] || {};
  } else if (order.customers && typeof order.customers === 'object') {
    customer = order.customers;
  }

  // Obtener transporte asignado
  const transportId = (customer.transport_id !== undefined ? customer.transport_id : null) ||
    (order.transport_id !== undefined ? order.transport_id : null);
  const transport = scheduledTransports.find(t => t.id === transportId);
  const carrier = transport ? transport.name : (customer.transport_id ? 'Sin transporte' : 'Sin transporte asignado');

  const activeItems = getActiveOrderItems(order);
  const itemsCount = sumOrderItemQuantities(activeItems);

  const { total } = await requireClosedOrderAmounts(order);

  // Formatear monto para rótulo (ej. 210500 → 0210500)
  const amount = formatShippingLabelCodAmount(total);

  // Debug: Verificar datos del customer
  console.log("🔍 Preparando shippingLabel - customer data:", {
    full_name: customer.full_name,
    address: customer.address,
    city: customer.city,
    province: customer.province,
    phone: customer.phone,
    hasAddress: !!customer.address
  });

  // Misma etiqueta que la tarjeta: COD (SEDE/MyM/Norte) → Contra Reembolso,
  // aunque en DB quede "Pendiente" del cierre (bug rótulo PENDIENTE).
  const transportName = transport ? transport.name : "";
  return {
    fullName: getOrderLabelDisplayName(order, customer),
    address: customer.address || "Sin dirección",
    locality: customer.city || "Sin localidad",
    province: customer.province || "Sin provincia",
    phone: customer.phone || "Sin teléfono",
    carrier: carrier,
    itemsCount: itemsCount.toString(),
    amount: amount,
    orderCode: order.order_number || order.id.substring(0, 8),
    paymentMethod: getClosedOrderPaymentLabel(order, transportName),
  };
}

function formatCustomerDisplayName(customer) {
  return formatPersonDisplayName(customer?.full_name || customer?.name || "");
}

function normalizeOrderCustomerRecord(order) {
  if (!order) return {};
  if (Array.isArray(order.customers)) return order.customers[0] || {};
  if (order.customers && typeof order.customers === "object") return order.customers;
  return {};
}

function getOrderCardDisplayIdentity(order, customer) {
  const pool = buildCustomerLabelNamePoolDetailed(customer);
  const entry = getPendingLabelNameEntry(customer, order) || pool[0];
  const activeButton = entry?.button || getOrderActiveLabelButtonIndex(order, customer);

  return {
    displayName: formatPersonDisplayName(entry?.full_name),
    displayDni: entry?.dni || order?.label_customer_dni || "",
    activeButton,
    pool,
  };
}

function buildLabelNameSwitcherHtml(order, customer) {
  const { pool, activeButton } = getOrderCardDisplayIdentity(order, customer);
  if (pool.length <= 1) return "";

  const buttons = pool
    .map((entry) => {
      const isActive = entry.button === activeButton;
      return `<button type="button" class="label-name-btn${isActive ? " is-active" : ""}" data-order-id="${order.id}" data-name-index="${entry.button}" title="${escapeHtml(entry.full_name)}" aria-label="Usar nombre ${entry.button}: ${escapeHtml(entry.full_name)}" aria-pressed="${isActive}">${entry.button}</button>`;
    })
    .join("");

  return `<span class="label-name-switcher">${buttons}</span>`;
}

function getOrderLabelNamePreview(order, customer) {
  const mainName = String(customer?.full_name || customer?.name || "").trim();
  const assigned = String(order?.label_customer_name || "").trim();

  if (assigned) {
    if (mainName && assigned.toLowerCase() !== mainName.toLowerCase()) {
      return { name: assigned, isSubName: true };
    }
    return null;
  }

  const entry = getPendingLabelNameEntry(customer, order);
  if (!entry || entry.isMain) return null;
  return { name: entry.full_name, isSubName: true };
}

function buildLabelSubNameHintHtml(order, customer) {
  const pool = buildCustomerLabelNamePoolDetailed(customer);
  if (pool.length > 1) return "";
  const preview = getOrderLabelNamePreview(order, customer);
  if (!preview?.isSubName || !preview.name) return "";
  return `<span class="label-subname-hint" style="color:#c62828;font-weight:600;margin-left:10px;">Sub nombre: ${escapeHtml(preview.name)}</span>`;
}

async function setOrderLabelNameSelection(orderId, buttonIndex) {
  const order = orders.find((o) => o.id === orderId);
  if (!order) throw new Error("Pedido no encontrado.");

  const customer = normalizeOrderCustomerRecord(order);
  const pool = buildCustomerLabelNamePoolDetailed(customer);
  const entry = pool.find((item) => item.button === buttonIndex);
  if (!entry) throw new Error("Nombre no disponible para este cliente.");

  if (!supabase) supabase = await getSupabase();
  if (!supabase) throw new Error("No se pudo conectar con la base de datos.");

  const { error } = await supabase
    .from("orders")
    .update({
      label_customer_name: entry.full_name,
      label_customer_dni: entry.dni || null,
    })
    .eq("id", orderId);

  if (error) throw error;

  order.label_customer_name = entry.full_name;
  order.label_customer_dni = entry.dni || null;
  refreshOrderCardLabelNameUI(orderId);
}

function refreshOrderCardLabelNameUI(orderId) {
  const order = orders.find((o) => o.id === orderId);
  if (!order) return;

  const card = document.querySelector(`.order-card[data-order-id="${orderId}"]`);
  if (!card) return;

  const customer = normalizeOrderCustomerRecord(order);
  const identity = getOrderCardDisplayIdentity(order, customer);
  const nameRow = card.querySelector(".customer-name");
  if (nameRow) {
    const nameText = nameRow.querySelector(".customer-name-text");
    if (nameText) nameText.textContent = identity.displayName;

    nameRow.querySelectorAll(".label-name-btn").forEach((btn) => {
      const idx = Number(btn.dataset.nameIndex);
      const isActive = idx === identity.activeButton;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });
  }

  const dniSpan = card.querySelector(".customer-label-dni");
  if (dniSpan) {
    if (identity.displayDni) {
      dniSpan.textContent = `🆔 DNI: ${formatDniDisplay(identity.displayDni)}`;
      dniSpan.style.display = "";
    } else {
      dniSpan.style.display = "none";
    }
  }
}

async function syncCustomerLabelRotationState(customerId) {
  if (!customerId) return;
  if (!supabase) supabase = await getSupabase();
  if (!supabase) return;

  const { data } = await supabase
    .from("customers")
    .select("label_name_cursor, additional_names")
    .eq("id", customerId)
    .maybeSingle();

  if (!data) return;

  orders.forEach((order) => {
    if (order.customer_id !== customerId) return;
    const customer = normalizeOrderCustomerRecord(order);
    if (!customer || typeof customer !== "object") return;
    customer.label_name_cursor = data.label_name_cursor;
    customer.additional_names = data.additional_names;
  });
}

function refreshOrderCardSubNameHint(orderId) {
  refreshOrderCardLabelNameUI(orderId);
}

function refreshCustomerOrdersSubNameHints(customerId) {
  orders
    .filter((order) => order.customer_id === customerId)
    .forEach((order) => refreshOrderCardLabelNameUI(order.id));
}

async function afterLabelPrintSuccess(order) {
  if (!order?.customer_id) {
    refreshOrderCardLabelNameUI(order?.id);
    return;
  }
  await syncCustomerLabelRotationState(order.customer_id);
  refreshCustomerOrdersSubNameHints(order.customer_id);
}

// Función para obtener nombre de cliente
function getCustomerName(order) {
  let customerName = '';
  if (Array.isArray(order.customers)) {
    customerName = order.customers[0]?.full_name || order.customers[0]?.name || '';
  } else if (order.customers && typeof order.customers === 'object') {
    customerName = order.customers.full_name || order.customers.name || '';
  }
  return (customerName || '').toString().toLowerCase();
}

// Función para obtener teléfono del cliente
function getCustomerPhone(order) {
  if (Array.isArray(order.customers)) return (order.customers[0]?.phone || '').toString().toLowerCase();
  if (order.customers && typeof order.customers === 'object') return (order.customers.phone || '').toString().toLowerCase();
  return '';
}

// Función para obtener DNI del cliente
function getCustomerDni(order) {
  if (Array.isArray(order.customers)) return (order.customers[0]?.dni || '').toString().toLowerCase();
  if (order.customers && typeof order.customers === 'object') return (order.customers.dni || '').toString().toLowerCase();
  return '';
}

// Función para filtrar pedidos por búsqueda
function matchesSearch(order) {
  const q = (currentSearch || '').trim().toLowerCase();
  if (!q) return true;
  const name = getCustomerName(order);
  const displayName = (() => {
    const full = name;
    const parts = full.trim().split(/\s+/);
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      const first = parts.slice(0, -1).join(' ');
      return `${last}, ${first}`.toLowerCase();
    }
    return full;
  })();
  return (
    name.includes(q) ||
    displayName.includes(q) ||
    getCustomerPhone(order).includes(q) ||
    getCustomerDni(order).includes(q)
  );
}

// Función para cargar transportes agendados
async function loadScheduledTransports() {
  if (!supabase) {
    supabase = await getSupabase();
  }
  if (!supabase) return [];

  try {
    const { data, error } = await supabase
      .from("transports")
      .select("*")
      .order("name", { ascending: true });

    if (error) {
      // Si la tabla no existe (404), simplemente retornar array vacío
      if (error.code === 'PGRST205' || error.message?.includes('Could not find the table')) {
        console.warn("⚠️ Tabla 'transports' no existe aún. Ejecuta el script SQL primero.");
        scheduledTransports = [];
        return [];
      }
      console.error("❌ Error cargando transportes:", error);
      return [];
    }

    scheduledTransports = data || [];
    populateExtractTransportSelect();
    return scheduledTransports;
  } catch (err) {
    console.warn("⚠️ Error al cargar transportes (tabla puede no existir):", err.message);
    scheduledTransports = [];
    populateExtractTransportSelect();
    return [];
  }
}

/** Un transporte por nombre canónico (evita duplicados Retira/Retiro en el Excel). */
function getTransportsForSelect() {
  const byKey = new Map();
  for (const transport of scheduledTransports) {
    const canonical = canonicalizeTransportName(transport.name || "");
    const key = normalizeTransportKey(canonical || transport.name || "");
    if (!key) continue;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, transport);
      continue;
    }
    const prefer =
      canonicalizeTransportName(transport.name) === canonical ? transport : existing;
    byKey.set(key, prefer);
  }
  return Array.from(byKey.values()).sort((a, b) =>
    String(a.name || "").localeCompare(String(b.name || ""), "es")
  );
}

function populateExtractTransportSelect() {
  const extractTransport = document.getElementById("extract-transport");
  const filterTransport = document.getElementById("filter-transport");
  const transports = getTransportsForSelect();

  if (extractTransport) {
    if (transports.length === 0) {
      extractTransport.innerHTML =
        '<option value="all">Todos los transportes</option><option value="">No hay transportes disponibles</option>';
    } else {
      extractTransport.innerHTML = '<option value="all">Todos los transportes</option>';
      transports.forEach((transport) => {
        const option = document.createElement("option");
        option.value = transport.id;
        option.textContent = canonicalizeTransportName(transport.name || "") || transport.name || "Sin nombre";
        extractTransport.appendChild(option);
      });
    }
  }

  if (filterTransport && transports.length > 0) {
    const prev = filterTransport.value;
    filterTransport.innerHTML = '<option value="">Seleccionar transporte...</option>';
    transports.forEach((transport) => {
      const option = document.createElement("option");
      option.value = transport.id;
      option.textContent = canonicalizeTransportName(transport.name || "") || transport.name || "Sin nombre";
      filterTransport.appendChild(option);
    });
    if (prev && [...filterTransport.options].some((o) => o.value === prev)) {
      filterTransport.value = prev;
    }
  }
}

// Función para obtener ofertas y promociones (reutilizada de orders.js)
// Resuelve promociones activas (2x1/2xMonto) para un set de variantes, en una fecha de
// referencia concreta (no siempre "hoy"). Necesario porque el RPC get_active_promotions_for_variants
// fija internamente current_date: sirve para vistas en vivo (tarjeta, detalle, ticket, rótulo)
// pero es incorrecto para reimprimir/recalcular una lista de envíos de OTRO día — aplicaría
// promos de hoy a pedidos viejos que nunca las tuvieron (o viceversa, con promos ya vencidas).
// Fix 2026-07-23.
async function getActivePromotionsForVariantsAtDate(variantIds, referenceDateStr) {
  if (!supabase || !Array.isArray(variantIds) || variantIds.length === 0) return [];

  const todayStr = new Date().toLocaleDateString("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
  });
  const refDate = referenceDateStr || todayStr;

  // Fecha de referencia = hoy: el RPC ya resuelve esto correctamente y es más eficiente.
  if (refDate === todayStr) {
    const { data, error } = await supabase.rpc('get_active_promotions_for_variants', {
      p_variant_ids: variantIds
    });
    return error ? [] : (data || []);
  }

  // Fecha distinta de hoy: resolver manualmente contra esa fecha (no contra la de hoy).
  const { data: variantRows, error: variantsError } = await supabase
    .from('product_variants')
    .select('id, product_id')
    .in('id', variantIds);
  if (variantsError || !variantRows || variantRows.length === 0) return [];

  const productIds = [...new Set(variantRows.map((v) => v.product_id).filter(Boolean))];
  const orFilters = [`variant_id.in.(${variantIds.join(',')})`];
  if (productIds.length > 0) orFilters.push(`product_id.in.(${productIds.join(',')})`);

  const { data: piRows, error: piError } = await supabase
    .from('promotion_items')
    .select('promotion_id, product_id, variant_id')
    .or(orFilters.join(','));
  if (piError || !piRows || piRows.length === 0) return [];

  const promotionIds = [...new Set(piRows.map((pi) => pi.promotion_id))];
  const { data: promos, error: promosError } = await supabase
    .from('promotions')
    .select('id, promo_type, fixed_amount, status, start_date, end_date')
    .in('id', promotionIds)
    .eq('status', 'active')
    .lte('start_date', refDate)
    .gte('end_date', refDate);
  if (promosError || !promos || promos.length === 0) return [];

  const productIdByVariant = new Map(variantRows.map((v) => [v.id, v.product_id]));

  return promos.map((promo) => {
    const relevantVariantIds = new Set();
    for (const pi of piRows) {
      if (pi.promotion_id !== promo.id) continue;
      if (pi.variant_id && variantIds.includes(pi.variant_id)) {
        relevantVariantIds.add(pi.variant_id);
      } else if (pi.product_id) {
        for (const vId of variantIds) {
          if (productIdByVariant.get(vId) === pi.product_id) relevantVariantIds.add(vId);
        }
      }
    }
    return {
      promotion_id: promo.id,
      promo_type: promo.promo_type,
      fixed_amount: promo.fixed_amount,
      variant_ids: Array.from(relevantVariantIds)
    };
  });
}

// referenceDate (opcional, formato 'YYYY-MM-DD'): fecha contra la que evaluar promociones
// activas. Por defecto "hoy" (uso normal: tarjeta/detalle/ticket/rótulo, vistas en vivo).
// La lista de envíos pasa la fecha filtrada del pedido, no la de hoy.
async function getOffersAndPromotionsForOrder(order, referenceDate) {
  if (!supabase || !order.order_items || order.order_items.length === 0) {
    return { offers: [], promotions: [], totalDiscount: 0, itemOffers: new Map(), itemPromos: new Map() };
  }

  const items = getActiveOrderItems(order);
  const variantIds = [];
  const itemVariantMap = new Map();
  const itemToVariantMap = new Map();

  for (const item of items) {
    let variantId = item.variant_id;
    if (variantId) {
      variantIds.push(variantId);
      if (!itemVariantMap.has(variantId)) {
        itemVariantMap.set(variantId, []);
      }
      itemVariantMap.get(variantId).push(item);
      itemToVariantMap.set(item.id, variantId);
    }
  }

  if (variantIds.length === 0) {
    return { offers: [], promotions: [], totalDiscount: 0, itemOffers: new Map(), itemPromos: new Map() };
  }

  // Con precio fijado al cierre, el desglose usa las promos de ese momento.
  const lock = order.id ? closeLocks.get(order.id) : null;
  const promotions = lock
    ? closeLockPromotions(
        lock,
        new Map(variantIds.map((id) => [id, closedProductIdByVariant.get(String(id)) ?? null]))
      )
    : await withPromotionDates(
        await getActivePromotionsForVariantsAtDate(variantIds, referenceDate)
      );
  const lockedOn = lock ? closeLockDate(lock) : null;
  const promoItems = lockedOn
    ? items.map((item) => {
        const loaded = item.created_at ? closeLockDate({ locked_at: item.created_at }) : null;
        return loaded && loaded > lockedOn ? { ...item, promo_loaded_on: lockedOn } : item;
      })
    : items;
  const itemOffersMap = new Map();
  const itemPromosMap = new Map();

  for (const promo of promotions) {
    const variantIdsInPromo = promo.variant_ids || [];
    const promoText = promo.promo_type === '2x1'
      ? '2x1'
      : promo.promo_type === '2xMonto' && promo.fixed_amount
        ? `2x$${promo.fixed_amount}`
        : null;

    if (promoText) {
      for (const variantId of variantIdsInPromo) {
        const itemsInPromo = itemVariantMap.get(variantId) || [];
        for (const item of itemsInPromo) {
          itemPromosMap.set(item.id, promoText);
        }
      }
    }
  }

  const totalDiscount = computeOrderItemsPromoDiscount(
    promoItems,
    promotions,
    getClosedOrderUnitPrice
  );

  return {
    offers: [],
    promotions: [],
    totalDiscount: totalDiscount,
    itemOffers: itemOffersMap,
    itemPromos: itemPromosMap
  };
}

async function withPromotionDates(promotions) {
  if (!supabase || !Array.isArray(promotions) || promotions.length === 0) return promotions || [];
  const missingDates = promotions.some((promo) => !promo.start_date || !promo.end_date);
  if (!missingDates) return promotions;
  const ids = [...new Set(promotions.map((promo) => promo.promotion_id).filter(Boolean))];
  if (ids.length === 0) return promotions;
  const { data, error } = await supabase
    .from("promotions")
    .select("id, start_date, end_date")
    .in("id", ids);
  if (error || !data) return promotions;
  const byId = new Map(data.map((row) => [String(row.id), row]));
  return promotions.map((promo) => {
    const row = byId.get(String(promo.promotion_id));
    if (!row) return promo;
    return {
      ...promo,
      start_date: promo.start_date || row.start_date,
      end_date: promo.end_date || row.end_date,
    };
  });
}

// Cache de descuentos de ofertas/promos por pedido. La tarjeta lo calcula al dibujarse;
// ticket, rótulo y nuevos dibujados (búsqueda) lo reutilizan para no consultar Supabase de
// nuevo. Se invalida si cambian los ítems activos, pasan 10 minutos o se recarga la lista.
const OFFERS_CACHE_TTL_MS = 10 * 60 * 1000;
const orderOffersCache = new Map();

function orderOffersSignature(order) {
  return getActiveOrderItems(order)
    .map((it) => `${it.id}:${it.variant_id || ""}:${it.quantity || 0}:${it.price_snapshot ?? ""}`)
    .join("|");
}

async function getOffersForOrderCached(order, { forceFresh = false } = {}) {
  const signature = orderOffersSignature(order);
  const hit = orderOffersCache.get(order.id);
  if (
    !forceFresh &&
    hit &&
    hit.signature === signature &&
    Date.now() - hit.at < OFFERS_CACHE_TTL_MS
  ) {
    return hit.data;
  }
  const data = await getOffersAndPromotionsForOrder(order);
  orderOffersCache.set(order.id, { signature, at: Date.now(), data });
  return data;
}

// Total a cobrar de cada pedido: sale de la base (order-amounts.js), no se recalcula acá.
const AMOUNTS_CACHE_TTL_MS = 5 * 60 * 1000;
const closedAmountsCache = new Map();
const closedProductIdByVariant = new Map();
let closeLocks = new Map();
let closedNotices = new Map();

function closedAmountsSignature(order) {
  return [order.total_amount, order.correo_shipping_cost, order.notes, orderOffersSignature(order)].join("|");
}

function cacheClosedAmounts(order, evidence) {
  const amounts = resolveOrderAmounts(order, evidence);
  closedAmountsCache.set(order.id, {
    signature: closedAmountsSignature(order),
    at: Date.now(),
    amounts,
  });
  return amounts;
}

async function getClosedOrderAmounts(order, { forceFresh = false } = {}) {
  const hit = closedAmountsCache.get(order.id);
  if (
    !forceFresh &&
    hit &&
    !hit.amounts.unverified &&
    hit.signature === closedAmountsSignature(order) &&
    Date.now() - hit.at < AMOUNTS_CACHE_TTL_MS
  ) {
    return hit.amounts;
  }
  const evidence = await loadOrderAmountsEvidence(supabase, [order]);
  return cacheClosedAmounts(order, evidence.get(order.id));
}

/** Para rótulo y ticket: sin total verificado no se imprime un monto a cobrar. */
async function requireClosedOrderAmounts(order) {
  const amounts = await getClosedOrderAmounts(order, { forceFresh: true });
  if (amounts.unverified) {
    throw new Error("No pude verificar el total del pedido. Revisá la conexión y reintentá.");
  }
  return amounts;
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-copy-updated-notice]");
  if (!button) return;
  const orderId = button.dataset.copyUpdatedNotice;
  const order = orders.find((o) => String(o.id) === String(orderId));
  if (!order) return;
  button.disabled = true;
  try {
    const amounts = await getClosedOrderAmounts(order, { forceFresh: true });
    const status = evaluateInformedTotal(closedNotices.get(order.id), amounts);
    if (!status?.updatedText) throw new Error("No pude armar el aviso con el total actual.");
    await copyUpdatedNotice(supabase, status);
    button.textContent = "Aviso copiado";
  } catch (error) {
    console.error("No se pudo copiar el aviso:", error);
    button.disabled = false;
    alert(error.message || "No se pudo copiar el aviso.");
  }
});

document.addEventListener("fyl:aviso-copiado", async ({ detail: orderId }) => {
  try {
    closedNotices.set(orderId, (await loadClosedNotices(supabase, [orderId])).get(orderId) || []);
  } catch (error) {
    console.warn("No se pudo releer el aviso informado:", error);
  }
});

function closedAmountsWarningHtml(amounts) {
  return amounts.warning
    ? `<div role="alert" style="margin-top: 8px; padding: 8px 10px; border-radius: 6px; background: #fff3cd; color: #664d03; font-size: 13px;">⚠️ ${amounts.warning}</div>`
    : "";
}

// Función para cargar pedidos cerrados
async function loadClosedOrders() {
  if (!supabase) {
    supabase = await getSupabase();
  }
  if (!supabase) {
    console.error("❌ Supabase no disponible");
    return;
  }

  // Recarga real desde la base: descartar descuentos de ofertas calculados antes
  orderOffersCache.clear();

  // Primero intentar con todas las columnas nuevas
  let selectFields = `
      id,
      order_number,
      status,
      total_amount,
      created_at,
      updated_at,
      closed_at,
      customer_id,
      notes,
      labels_printed,
      labels_count,
      transport_id,
      local_deferred_pickup,
      payment_method,
      label_customer_name,
      label_customer_dni,
      payment_confirmed_at,
      correo_shipping_cost,
      closed_fulfillment_status,
      order_items (
        id,
        product_name,
        color,
        size,
        quantity,
        price_snapshot,
        status,
        imagen,
        variant_id,
        created_at
      )
    `;

  let response = await supabase
    .from("orders")
    .select(selectFields)
    .eq("status", "closed")
    .order("created_at", { ascending: false });

  // Si hay error por columnas inexistentes, intentar sin ellas
  if (response.error && (response.error.code === '42703' || response.error.message?.includes('does not exist'))) {
    console.warn("⚠️ Algunas columnas no existen aún. Cargando sin labels_printed, labels_count y transport_id.");
    selectFields = `
      id,
      order_number,
      status,
      total_amount,
      created_at,
      updated_at,
      closed_at,
      customer_id,
      notes,
      order_items (
        id,
        product_name,
        color,
        size,
        quantity,
        price_snapshot,
        status,
        imagen,
        variant_id,
        created_at
      )
    `;

    response = await supabase
      .from("orders")
      .select(selectFields)
      .eq("status", "closed")
      .order("created_at", { ascending: false });
  }

  let data = response.data;
  let error = response.error;

  if (data && !error && data.length > 0) {
    const customerIds = [...new Set(data.map(order => order.customer_id).filter(Boolean))];

    if (customerIds.length > 0) {
      // Intentar cargar transport_id de customers, pero si no existe, continuar sin él
      let customerSelectFields = "id, customer_number, full_name, address, phone, city, province, dni, email, transport_id, additional_names, label_name_cursor, preferred_payment_method";
      let customersResponse = await supabase
        .from("customers")
        .select(customerSelectFields)
        .in("id", customerIds);

      // Si columnas nuevas no existen, intentar sin ellas
      if (customersResponse.error && (customersResponse.error.code === '42703' || customersResponse.error.message?.includes('does not exist'))) {
        console.warn("⚠️ Columnas additional_names/label_name_cursor/preferred_payment_method no disponibles en customers.");
        customerSelectFields = "id, customer_number, full_name, address, phone, city, province, dni, email, transport_id, additional_names, label_name_cursor";
        customersResponse = await supabase
          .from("customers")
          .select(customerSelectFields)
          .in("id", customerIds);
      }

      // Si transport_id no existe en customers, intentar sin él
      if (customersResponse.error && (customersResponse.error.code === '42703' || customersResponse.error.message?.includes('does not exist'))) {
        console.warn("⚠️ Columna transport_id no existe en customers aún.");
        customerSelectFields = "id, customer_number, full_name, address, phone, city, province, dni, email";
        customersResponse = await supabase
          .from("customers")
          .select(customerSelectFields)
          .in("id", customerIds);
      }

      const { data: customersData, error: customersError } = customersResponse;

      // Debug: Verificar que transport_id se está cargando
      if (customersData && customersData.length > 0) {
        console.log("🔍 Customers cargados con transport_id:", customersData.map(c => ({
          id: c.id?.substring(0, 8),
          name: c.full_name,
          transport_id: c.transport_id
        })));
      }

      if (customersError) {
        console.error("❌ Error obteniendo datos de customers:", customersError);
      }

      const customersMap = new Map();
      if (customersData) {
        customersData.forEach(c => {
          customersMap.set(c.id, c);
          // Debug: Log para verificar transport_id en customers
          if (c.transport_id) {
            console.log(`🔍 Customer ${c.id?.substring(0, 8)} (${c.full_name}) tiene transport_id:`, c.transport_id);
          }
        });
      }

      data = data.map(order => {
        const customer = customersMap.get(order.customer_id) || {};
        // Asegurar que el customer tenga el id del pedido
        if (!customer.id && order.customer_id) {
          customer.id = order.customer_id;
        }
        // Asegurar que transport_id esté en el customer si existe
        if (customer.transport_id === undefined && order.transport_id !== undefined) {
          customer.transport_id = order.transport_id;
        }

        // Debug: Log para verificar qué transport_id tiene el order
        if (order.customer_id) {
          console.log(`🔍 Order ${order.order_number || order.id?.substring(0, 8)} - customer_id: ${order.customer_id?.substring(0, 8)}, customer.transport_id:`, customer.transport_id, "order.transport_id:", order.transport_id);
        }

        // Agregar valores por defecto si las columnas no existen
        return {
          ...order,
          labels_printed: order.labels_printed || false,
          labels_count: order.labels_count || 1,
          transport_id: order.transport_id || customer.transport_id || null,
          customers: customer
        };
      });
    }
  }

  if (error) {
    console.error("❌ Error cargando pedidos cerrados:", error);
    orders = [];
    updateClosedOrdersHeaderCount(0);
    const container = document.getElementById("orders-content");
    if (container) {
      container.innerHTML = `
        <div class="empty-orders">
          <h2>Error al cargar pedidos</h2>
          <p>${error.message || 'Error desconocido'}</p>
          <p style="margin-top: 16px; font-size: 14px; color: #666;">
            ⚠️ Si ves errores sobre columnas inexistentes, ejecuta el script SQL:<br/>
            <code>supabase/canonical/16_closed_orders_transport.sql</code>
          </p>
        </div>
      `;
    }
    return;
  }

  // Retiro (Apartados / cobro local) no es "cerrado de envío": misma exclusión que Pedidos legacy.
  data = excludeRetiroBoardOrdersFromClosedList(data || []);

  // Cargar precio de catálogo por variante para corregir snapshots legacy corruptos.
  closedOrdersVariantPriceMap.clear();
  const variantIds = Array.from(
    new Set(
      (data || [])
        .flatMap((o) => o?.order_items || [])
        .map((it) => (it?.variant_id != null ? String(it.variant_id).trim() : ""))
        .filter(Boolean)
    )
  );
  if (variantIds.length > 0) {
    const { data: variantsData, error: variantsError } = await supabase
      .from("product_variants")
      .select("id, price, product_id")
      .in("id", variantIds);
    if (!variantsError) {
      (variantsData || []).forEach((v) => {
        const id = v?.id != null ? String(v.id).trim() : "";
        if (id) closedOrdersVariantPriceMap.set(id, v?.price ?? null);
        if (id) closedProductIdByVariant.set(id, v?.product_id ?? null);
      });
    } else {
      console.warn("⚠️ No se pudieron cargar precios de variantes para fallback legacy:", variantsError.message || variantsError);
    }
  }

  closedAmountsCache.clear();
  closeLocks = await loadCloseLocks(supabase, (data || []).map((o) => o.id));
  const evidence = await loadOrderAmountsEvidence(supabase, data || []);
  for (const order of data || []) cacheClosedAmounts(order, evidence.get(order.id));
  try {
    closedNotices = await loadClosedNotices(supabase, (data || []).map((o) => o.id));
  } catch (error) {
    console.warn("No se pudieron cargar los avisos informados:", error);
    closedNotices = new Map();
  }

  orders = data || [];
  displayOrders();
}

// Función para renderizar tarjeta de pedido
async function renderOrderCard(order) {
  let customer = {};
  if (Array.isArray(order.customers)) {
    customer = order.customers[0] || {};
  } else if (order.customers && typeof order.customers === 'object') {
    customer = order.customers;
  }

  const customerEmail = customer.email || "Sin email";
  // Reusa el cálculo si ya está (buscar/filtrar vuelve a dibujar las tarjetas: antes era una
  // consulta a Supabase por tarjeta en cada pulsación). loadClosedOrders() vacía el cache.
  const offersData = await getOffersForOrderCached(order);

  const activeItems = getActiveOrderItems(order);
  const totalProducts = sumOrderItemQuantities(activeItems);

  const {
    shippingAmount,
    discountAmount,
    extrasAmount,
    extrasPercentage,
  } = parseClosedOrderPricingExtras(order);

  const amounts = await getClosedOrderAmounts(order);

  // Obtener transporte asignado (manejar si no existe la columna)
  // Priorizar transport_id del customer sobre el del order
  let transportId = null;

  // Debug: Ver qué tiene el customer
  console.log(`🔍 Renderizando pedido ${order.order_number || order.id?.substring(0, 8)} - customer:`, {
    isArray: Array.isArray(customer),
    hasTransportId: customer?.transport_id,
    transportIdValue: customer?.transport_id,
    customerKeys: customer ? Object.keys(customer) : []
  });

  if (customer && typeof customer === 'object') {
    if (Array.isArray(customer)) {
      const custTransportId = customer[0]?.transport_id;
      transportId = (custTransportId !== undefined && custTransportId !== null && custTransportId !== '') ? String(custTransportId) : null;
      console.log(`  → Customer es array, transportId obtenido:`, transportId);
    } else {
      const custTransportId = customer.transport_id;
      transportId = (custTransportId !== undefined && custTransportId !== null && custTransportId !== '') ? String(custTransportId) : null;
      console.log(`  → Customer es objeto, transportId obtenido:`, transportId, "de customer.transport_id:", custTransportId);
    }
  }
  // Fallback al transport_id del order si no está en customer
  if (!transportId && order.transport_id !== undefined && order.transport_id !== null && order.transport_id !== '') {
    transportId = String(order.transport_id);
    console.log(`  → Usando transport_id del order como fallback:`, transportId);
  }

  // Buscar el transporte en la lista de transportes agendados (comparar como strings)
  const transport = transportId ? scheduledTransports.find(t => String(t.id) === String(transportId)) : null;
  const transportName = transport
    ? canonicalizeTransportName(transport.name || "")
    : (transportId ? "Transporte no encontrado" : "Sin transporte asignado");
  const transportOptions = [];
  const seenTransportOptionKeys = new Set();
  for (const t of scheduledTransports) {
    const canonicalName = canonicalizeTransportName(t?.name || "");
    const key = normalizeTransportKey(canonicalName || t?.name || "");
    if (!key || seenTransportOptionKeys.has(key)) continue;
    seenTransportOptionKeys.add(key);
    transportOptions.push({
      ...t,
      displayName: canonicalName || t?.name || "Sin nombre",
      canonicalKey: key,
    });
  }
  const selectedTransportOption = transportOptions.find((opt) => {
    if (!transportId) return false;
    if (String(transportId) === String(opt.id)) return true;
    if (!transport) return false;
    return normalizeTransportKey(transportName) === opt.canonicalKey;
  });
  const selectedTransportOptionId = selectedTransportOption ? String(selectedTransportOption.id) : null;

  // Debug: Log para verificar el transporte asignado
  console.log(`🔍 Pedido ${order.order_number || order.id?.substring(0, 8)}: transportId=${transportId}, transport encontrado:`, transport ? transport.name : `NO ENCONTRADO (hay ${scheduledTransports.length} transportes disponibles: ${scheduledTransports.map(t => t.name).join(', ')})`);

  // Estado de rótulos (valores por defecto si las columnas no existen)
  const labelsPrinted = order.labels_printed !== undefined ? order.labels_printed : false;
  const labelsCount = order.labels_count !== undefined ? order.labels_count : 1;
  
  // Estado de ticket impreso (usando un campo temporal en el objeto order)
  const ticketPrinted = order.ticket_printed !== undefined ? order.ticket_printed : false;

  const orderDisplayNumber = order.order_number || order.id.substring(0, 8);
  const labelIdentity = getOrderCardDisplayIdentity(order, customer);
  const showLocalZoneBadge = isClosedOrderFromLocalZoneWithShipping(
    order,
    customer,
    transportName
  );

  const fulfillmentBlocked = requiresPaymentConfirmation(order) && !order.payment_confirmed_at;
  const blockMessage = fulfillmentBlocked ? getFulfillmentBlockMessage(order, transportName) : "";
  const canFinalize = labelsPrinted && canFinalizeClosedOrder(order);
  const paymentLabel = getClosedOrderPaymentLabel(order, transportName);
  const showCodPaymentBtn = isCodTransportName(transportName);
  const codPaymentSwitchable = canSwitchCodToPagado(order, transportName);

  return `
    <div class="order-card${showLocalZoneBadge ? " order-card--local-zone-shipping" : ""}${fulfillmentBlocked ? " order-card--blocked" : ""}" data-order-id="${order.id}">
      <div class="order-header">
        <div class="order-id">Pedido #${orderDisplayNumber}</div>
        <div class="order-header-badges">
          ${showLocalZoneBadge ? `<span class="order-local-zone-badge" title="Clienta de zona con retiro en local; este pedido se envía a domicilio">Pedido del local</span>` : ""}
          <div class="order-status">Cerrado</div>
        </div>
      </div>
      ${blockMessage ? `<div class="order-fulfillment-block" role="status">${blockMessage}</div>` : ""}
      <div class="customer-info">
        <div class="customer-name">
          ${customer.customer_number ? `<span style="color: #CD844D; font-weight: 600;">#${customer.customer_number}</span>` : ""}
          <span class="customer-name-text">${labelIdentity.displayName}</span>
          ${buildLabelNameSwitcherHtml(order, customer)}
          ${buildLabelSubNameHintHtml(order, customer)}
          ${transport ? `<span style="padding: 4px 8px; background: #e3f2fd; color: #1565c0; border-radius: 4px; font-size: 12px; font-weight: 500;">🚚 ${transportName}</span>` : ''}
        </div>
        <div class="customer-details">
          ${labelIdentity.displayDni ? `<span class="customer-label-dni">🆔 DNI: ${formatDniDisplay(labelIdentity.displayDni)}</span>` : ""}
          <span>📞 ${customer.phone || "Sin teléfono"}</span>
          <span>📧 ${customerEmail}</span>
          ${customer.address ? `<span>🏠 ${customer.address}</span>` : ""}
          ${(customer.city || customer.province) ? `<span>📍 ${[customer.city, customer.province].filter(Boolean).join(" - ")}</span>` : ""}
        </div>
      </div>
      <div class="transport-section">
        <strong>🚚 Transporte:</strong>
        ${scheduledTransports.length > 0 ? `
        <div class="transport-selector">
          <select class="transport-select" data-order-id="${order.id}" data-customer-id="${order.customer_id || customer.id || ''}" ${selectedTransportOptionId ? `data-current-transport="${selectedTransportOptionId}"` : ''}>
            <option value="" ${!transportId ? 'selected' : ''}>Sin transporte</option>
            ${transportOptions.map(t => {
    const isSelected = selectedTransportOptionId && String(selectedTransportOptionId) === String(t.id);
    if (isSelected) {
      console.log(`✅ Transporte seleccionado en select: ${t.name} (${t.id}) para pedido ${order.order_number || order.id?.substring(0, 8)}`);
    }
    return `<option value="${t.id}" ${isSelected ? 'selected' : ''}>${t.displayName || 'Sin nombre'}</option>`;
  }).join('')}
          </select>
          ${selectedTransportOptionId ? `<input type="hidden" class="transport-id-debug" value="${selectedTransportOptionId}" data-order-id="${order.id}" />` : ''}
          <button class="btn btn-primary" style="padding: 6px 12px; font-size: 12px;" data-create-transport="${order.id}">+ Nuevo</button>
        </div>
        ` : `
        <div style="margin-top: 8px; padding: 8px; background: #fff3cd; border-radius: 6px; font-size: 13px; color: #856404;">
          ⚠️ La tabla de transportes no existe aún. Ejecuta el script SQL primero.
          <button class="btn btn-primary" style="padding: 6px 12px; font-size: 12px; margin-left: 8px;" data-create-transport="${order.id}">+ Crear Transporte</button>
        </div>
        `}
        <div style="margin-top: 8px; font-size: 13px; color: #666;">
          ${transport ? `<strong>Asignado:</strong> ${transportName || 'Sin nombre'}${transport.details ? ` - ${transport.details}` : ''}` : transportId ? `<strong>Asignado:</strong> Transporte (ID: ${transportId.substring(0, 8)}...)` : '<em>No hay transporte asignado</em>'}
        </div>
        ${showCodPaymentBtn ? `
        <div class="order-payment-method-row">
          <strong>💳 Método de pago:</strong>
          <button
            type="button"
            class="btn btn-payment-method${paymentLabel === ORDER_PAYMENT_METHOD.PAGADO ? " btn-payment-method--pagado" : ""}"
            data-switch-cod-payment="${order.id}"
            ${codPaymentSwitchable ? "" : "disabled"}
            title="${codPaymentSwitchable ? "Cambiar a Pagado" : paymentLabel}"
          >${paymentLabel}</button>
        </div>
        ` : ""}
      </div>
      <div class="order-summary">
        <div class="order-summary-item">
          <span>📦 Productos totales:</span>
          <strong>${totalProducts}</strong>
        </div>
        ${shippingAmount > 0 ? `
        <div class="order-summary-item">
          <span>🚚 Envío:</span>
          <span style="color: #2196f3;">${formatCurrency(shippingAmount)}</span>
        </div>
        ` : ''}
        ${discountAmount > 0 ? `
        <div class="order-summary-item">
          <span>💸 Descuento:</span>
          <span style="color: #f44336;">-${formatCurrency(discountAmount)}</span>
        </div>
        ` : ''}
        ${extrasAmount > 0 ? `
        <div class="order-summary-item">
          <span>➕ Extras:</span>
          <span style="color: #9c27b0;">${formatCurrency(extrasAmount)}</span>
        </div>
        ` : ''}
        ${offersData.totalDiscount > 0 ? `
        <div class="order-summary-item">
          <span>🔥 Descuentos (ofertas/promos):</span>
          <span style="color: #ff9800;">-${formatCurrency(offersData.totalDiscount)}</span>
        </div>
        ` : ''}
      </div>
      <div class="labels-section">
        <strong>🏷️ Rótulos:</strong>
        <div class="labels-controls">
          <button class="btn-labels-decrease" data-order-id="${order.id}" style="font-weight: bold;">-</button>
          <input type="number" class="labels-count-input" data-order-id="${order.id}" value="${labelsCount}" min="1" />
          <button class="btn-labels-increase" data-order-id="${order.id}" style="font-weight: bold;">+</button>
          <button class="btn btn-success" data-print-all="${order.id}" style="margin-left: 12px;">Imprimir todo</button>
          <button class="btn btn-warning" data-print-labels="${order.id}" style="margin-left: 8px;">Imprimir rótulos</button>
          <button class="btn btn-primary" data-print-ticket="${order.id}" style="margin-left: 8px; color: #000 !important;">Imprimir ticket</button>
        </div>
        <div class="labels-printed-badge ${labelsPrinted ? 'printed' : 'not-printed'}">
          ${labelsPrinted ? '✅ Rótulos impresos' : '⚠️ Rótulos no impresos'}
        </div>
        <div class="labels-printed-badge ${ticketPrinted ? 'printed' : 'not-printed'}" style="margin-top: 8px;">
          ${ticketPrinted ? '✅ Ticket impreso' : '⚠️ Ticket no impreso'}
        </div>
      </div>
      <div class="order-total">
        <span>${amounts.shipping ? "Total a cobrar" : "Total"}</span>
        <span>${formatCurrency(amounts.total)}</span>
      </div>
      ${amounts.shipping ? `<div style="text-align: right; font-size: 13px; color: #666;">Productos ${formatCurrency(amounts.products)} + envío Correo ${formatCurrency(amounts.shipping)}</div>` : ""}
      ${closedAmountsWarningHtml(amounts)}
      ${informedTotalHtml(order.id, evaluateInformedTotal(closedNotices.get(order.id), amounts))}
      <div class="order-actions">
        <button class="btn btn-primary" data-show-detail="${order.id}">Ver Detalle</button>
        <button class="btn btn-secondary" data-revert-order="${order.id}">Volver a Apartados</button>
        <button class="btn" style="background: #CD844D; color: white;" data-send-closed-to-local="${order.id}">
          🏪 Enviar al local
        </button>
        <button class="btn btn-success" data-finalize-order="${order.id}" ${!canFinalize ? "disabled" : ""}>
          Finalizar (Enviar)
        </button>
      </div>
    </div>
  `;
}

function updateClosedOrdersHeaderCount(totalCount, visibleCount = null) {
  const badge = document.getElementById("closed-orders-count");
  const total = Math.max(0, Number(totalCount) || 0);
  const visible =
    visibleCount == null ? total : Math.max(0, Number(visibleCount) || 0);
  const searching = Boolean(String(currentSearch || "").trim());

  if (badge) {
    badge.textContent = searching && visible !== total
      ? `${visible}/${total}`
      : String(total);
    badge.classList.toggle("is-empty", total === 0);
    badge.setAttribute(
      "aria-label",
      searching && visible !== total
        ? `${visible} de ${total} pedidos cerrados`
        : `${total} pedido${total === 1 ? "" : "s"} cerrado${total === 1 ? "" : "s"}`
    );
  }

  document.title = total > 0
    ? `🚚 Pedidos Cerrados (${total}) - Catálogo FYL`
    : "🚚 Pedidos Cerrados - Catálogo FYL";
}

// Función para mostrar pedidos
async function displayOrders() {
  const container = document.getElementById("orders-content");
  if (!container) return;

  const filtered = orders.filter(matchesSearch);
  updateClosedOrdersHeaderCount(orders.length, filtered.length);

  if (!filtered.length) {
    container.innerHTML = `
      <div class="empty-orders">
        <h2>No hay pedidos cerrados</h2>
        <p>No se encontraron pedidos con el filtro seleccionado.</p>
      </div>
    `;
    return;
  }

  const cardsPromises = filtered.map(async (order) => await renderOrderCard(order));
  const cardsHtml = (await Promise.all(cardsPromises)).join("");

  container.innerHTML = `<div class="orders-list">${cardsHtml}</div>`;
  attachEventHandlers();
}

// Función para configurar controles de búsqueda
function setupSearchControls() {
  const input = document.getElementById('search-input');
  if (!input) return;
  input.value = currentSearch;
  input.addEventListener('input', () => {
    if (searchDebounce) clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      currentSearch = input.value || '';
      displayOrders();
    }, 250);
  });
}

// Función para guardar transporte
async function saveTransport(customerId, transportId) {
  if (!supabase) {
    supabase = await getSupabase();
  }
  if (!supabase) {
    alert("Error: No se pudo conectar con la base de datos.");
    return false;
  }

  if (!customerId) {
    console.error("❌ Error: customerId no válido");
    alert("Error: No se pudo identificar al cliente.");
    return false;
  }

  console.log("💾 Guardando transporte:", { customerId, transportId });

  // Intentar usar función RPC primero (más confiable)
  let updateSuccess = false;
  let updateError = null;

  try {
    const { data: rpcData, error: rpcError } = await supabase.rpc("rpc_update_customer_transport", {
      p_customer_id: customerId,
      p_transport_id: transportId || null
    });

    if (rpcError) {
      // Si la función RPC no existe, usar UPDATE directo
      if (rpcError.code === '42883' || rpcError.message?.includes('does not exist')) {
        console.warn("⚠️ Función RPC no existe, usando UPDATE directo");
        updateError = null; // Continuar con UPDATE directo
      } else {
        updateError = rpcError;
      }
    } else {
      console.log("✅ Transporte guardado usando RPC. Datos:", rpcData);
      updateSuccess = true;
    }
  } catch (err) {
    console.warn("⚠️ Error al usar RPC, intentando UPDATE directo:", err.message);
    updateError = null; // Continuar con UPDATE directo
  }

  // Si RPC no funcionó, usar UPDATE directo
  if (!updateSuccess) {
    const { error: directUpdateError } = await supabase
      .from("customers")
      .update({ transport_id: transportId || null })
      .eq("id", customerId);

    if (directUpdateError) {
      // Si la columna no existe, mostrar mensaje informativo
      if (directUpdateError.code === '42703' || directUpdateError.message?.includes('does not exist')) {
        alert("⚠️ La columna 'transport_id' no existe aún. Por favor ejecuta el script SQL primero:\nsupabase/canonical/16_closed_orders_transport.sql");
        return false;
      }
      console.error("❌ Error guardando transporte:", directUpdateError);
      alert("No se pudo guardar el transporte: " + (directUpdateError.message || 'Error desconocido'));
      return false;
    }
    console.log("✅ UPDATE directo ejecutado correctamente");
  }

  // Esperar un momento para que la actualización se propague
  await new Promise(resolve => setTimeout(resolve, 300));

  // Verificar que se guardó correctamente consultando directamente
  const { data: verifyData, error: verifyError } = await supabase
    .from("customers")
    .select("id, transport_id, full_name")
    .eq("id", customerId)
    .single();

  if (verifyError) {
    console.error("❌ Error verificando transporte guardado:", verifyError);
  } else {
    console.log("✅ Verificación: customer tiene transport_id =", verifyData?.transport_id, "Nombre:", verifyData?.full_name);

    // Si la verificación muestra null pero debería tener valor, hay un problema
    if (!verifyData?.transport_id && transportId) {
      console.error("❌ PROBLEMA: El transporte se guardó pero la verificación muestra null. Puede ser un problema de RLS.");
      console.log("💡 Solución: Verifica que la política 'customers_admin_update' exista en Supabase.");
    }
  }

  // Actualizar el estado local antes de recargar para mantener la selección
  const order = orders.find(o => o.customer_id === customerId);
  if (order && order.customers) {
    if (typeof order.customers === 'object' && !Array.isArray(order.customers)) {
      order.customers.transport_id = transportId || null;
      console.log("💾 Estado local actualizado - customer.transport_id:", order.customers.transport_id);
    } else if (Array.isArray(order.customers) && order.customers.length > 0) {
      order.customers[0].transport_id = transportId || null;
      console.log("💾 Estado local actualizado - customer[0].transport_id:", order.customers[0].transport_id);
    }
  }

  // Recargar transportes primero para asegurar que estén disponibles
  await loadScheduledTransports();
  console.log("📋 Transportes recargados:", scheduledTransports.length, "transportes disponibles:", scheduledTransports.map(t => `${t.name} (${t.id?.substring(0, 8)})`).join(', '));

  // Esperar un momento adicional para que la BD se actualice completamente
  await new Promise(resolve => setTimeout(resolve, 500));

  // Forzar recarga de pedidos limpiando el array primero
  orders = [];

  // Recargar pedidos para actualizar la vista (esto recargará desde la BD con el transport_id actualizado)
  await loadClosedOrders();

  // Verificar que el pedido se cargó con el transporte correcto
  const updatedOrder = orders.find(o => o.customer_id === customerId);
  if (updatedOrder) {
    const updatedCustomer = Array.isArray(updatedOrder.customers) ? updatedOrder.customers[0] : updatedOrder.customers;
    console.log("🔍 Después de recargar - Order tiene customer.transport_id:", updatedCustomer?.transport_id);
  }

  return true;
}

// Función para crear nuevo transporte
async function createNewTransport(name, details) {
  if (!supabase) {
    supabase = await getSupabase();
  }
  if (!supabase) {
    alert("Error: No se pudo conectar con la base de datos.");
    return null;
  }

  if (!name || name.trim() === '') {
    alert("El nombre del transporte es requerido.");
    return null;
  }

  const rawName = String(name || "").trim();
  const canonicalName = canonicalizeTransportName(rawName);
  const canonicalKey = normalizeTransportKey(canonicalName);
  if (!canonicalKey) {
    alert("El nombre del transporte es requerido.");
    return null;
  }

  // Verificación local rápida para evitar roundtrip cuando ya existe en memoria.
  const duplicateInMemory = scheduledTransports.some(
    (t) => normalizeTransportKey(t?.name) === canonicalKey
  );
  if (duplicateInMemory) {
    alert(`Ya existe el transporte "${canonicalName}".`);
    return null;
  }

  // Verificación remota para cubrir listas desactualizadas y evitar duplicados por alias/mayúsculas.
  const { data: existingTransports, error: existingError } = await supabase
    .from("transports")
    .select("id, name");
  if (existingError) {
    console.warn("⚠️ No se pudo validar duplicados en transports:", existingError);
  } else {
    const duplicate = (existingTransports || []).find(
      (t) => normalizeTransportKey(t?.name) === canonicalKey
    );
    if (duplicate) {
      alert(`Ya existe el transporte "${canonicalName}" (${duplicate.name}).`);
      return null;
    }
  }

  const { data, error } = await supabase
    .from("transports")
    .insert({ name: canonicalName, details: details?.trim() || null })
    .select()
    .single();

  if (error) {
    // Si la tabla no existe, mostrar mensaje informativo
    if (error.code === 'PGRST205' || error.message?.includes('Could not find the table')) {
      alert("⚠️ La tabla 'transports' no existe aún. Por favor ejecuta el script SQL primero:\n\nsupabase/canonical/16_closed_orders_transport.sql\n\nDespués de ejecutar el script, podrás crear transportes.");
      return null;
    }
    console.error("❌ Error creando transporte:", error);
    alert("No se pudo crear el transporte: " + (error.message || 'Error desconocido'));
    return null;
  }

  console.log("✅ Transporte creado correctamente");
  await loadScheduledTransports();
  return data;
}

// Guarda la cantidad de rótulos en la base. Devuelve true/false (no recarga la lista).
async function persistLabelsCount(orderId, count) {
  try {
    if (!supabase) {
      supabase = await getSupabase();
    }
    if (!supabase) {
      alert("Error: No se pudo conectar con la base de datos.");
      return false;
    }

    const { error } = await supabase.rpc("rpc_update_order_labels_count", {
      p_order_id: orderId,
      p_labels_count: count
    });

    if (error) {
      // Si la función RPC no existe, intentar actualizar directamente
      if (error.code === '42883' || error.message?.includes('does not exist')) {
        console.warn("⚠️ Función RPC no existe aún. Intentando actualización directa...");
        const { error: updateError } = await supabase
          .from("orders")
          .update({ labels_count: count })
          .eq("id", orderId);

        if (updateError) {
          if (updateError.code === '42703') {
            alert("⚠️ La columna 'labels_count' no existe aún. Por favor ejecuta el script SQL primero:\nsupabase/canonical/16_closed_orders_transport.sql");
            return false;
          }
          console.error("❌ Error actualizando cantidad de rótulos:", updateError);
          alert("No se pudo actualizar la cantidad de rótulos.");
          return false;
        }
      } else {
        console.error("❌ Error actualizando cantidad de rótulos:", error);
        alert("No se pudo actualizar la cantidad de rótulos: " + (error.message || 'Error desconocido'));
        return false;
      }
    }

    console.log("✅ Cantidad de rótulos actualizada");
    return true;
  } catch (err) {
    console.error("❌ Error actualizando cantidad de rótulos:", err);
    alert("No se pudo actualizar la cantidad de rótulos: " + (err?.message || 'Error desconocido'));
    return false;
  }
}

// Guardados de cantidad de rótulos en curso, por pedido. Las impresiones esperan a que
// terminen: antes imprimían con el valor viejo si se tocaba "Imprimir" apenas se cambiaba
// el número (el guardado + recarga de la lista tardaba más que el clic).
const pendingLabelsCountSaves = new Map();

function getLabelsCountInput(orderId) {
  return document.querySelector(`.labels-count-input[data-order-id="${orderId}"]`);
}

function parseLabelsCount(value) {
  return Math.max(1, parseInt(value, 10) || 1);
}

// Actualiza memoria al instante y guarda en la base, encadenando guardados del mismo
// pedido para que el último valor siempre sea el que queda. Resuelve true/false.
function queueLabelsCountSave(orderId, count) {
  const order = orders.find((o) => o.id === orderId);
  const previous = order ? parseLabelsCount(order.labels_count) : 1;
  if (order) order.labels_count = count;

  const previousSave = pendingLabelsCountSaves.get(orderId) || Promise.resolve(true);
  const save = previousSave
    .then(() => persistLabelsCount(orderId, count))
    .then((ok) => {
      if (!ok) {
        // Volver al valor anterior solo si nadie lo cambió mientras tanto.
        if (order && order.labels_count === count) order.labels_count = previous;
        const input = getLabelsCountInput(orderId);
        if (input && parseLabelsCount(input.value) === count) input.value = previous;
      }
      return ok;
    });

  pendingLabelsCountSaves.set(orderId, save);
  save.then(() => {
    if (pendingLabelsCountSaves.get(orderId) === save) pendingLabelsCountSaves.delete(orderId);
  });
  return save;
}

// Cantidad de rótulos a imprimir = lo que se ve en pantalla, ya guardado.
// Devuelve null si el guardado falló (no se debe imprimir con una cantidad dudosa).
async function resolveLabelsCountForPrint(order) {
  const input = getLabelsCountInput(order.id);
  if (input) {
    const typed = parseLabelsCount(input.value);
    input.value = typed;
    if (typed !== parseLabelsCount(order.labels_count)) {
      queueLabelsCountSave(order.id, typed);
    }
  }

  const pending = pendingLabelsCountSaves.get(order.id);
  if (pending && !(await pending)) {
    alert("No se pudo guardar la cantidad de rótulos. Revisá la conexión y volvé a intentar.");
    return null;
  }

  return parseLabelsCount(order.labels_count);
}

// Función para actualizar cantidad de rótulos (botones +/- y campo numérico)
async function updateLabelsCount(orderId, count) {
  return queueLabelsCountSave(orderId, parseLabelsCount(count));
}

// Refleja "rótulos impresos" al instante en memoria y en la tarjeta, sin recargar la lista:
// el botón Finalizar se habilita acá. Antes esperaba una recarga completa (pedidos, clientes,
// precios y una consulta de promos por tarjeta), que tardaba según la conexión.
function applyLabelsPrintedLocally(orderId) {
  const order = orders.find((o) => o.id === orderId);
  if (order) order.labels_printed = true;

  const card = document.querySelector(`.order-card[data-order-id="${orderId}"]`);
  if (!card) return;

  const labelsBadge = card.querySelectorAll('.labels-printed-badge')[0];
  if (labelsBadge) {
    labelsBadge.className = 'labels-printed-badge printed';
    labelsBadge.textContent = '✅ Rótulos impresos';
  }

  // Misma condición que al dibujar la tarjeta: rótulos impresos + pedido finalizable
  const finalizeBtn = card.querySelector('[data-finalize-order]');
  if (finalizeBtn && order && canFinalizeClosedOrder(order)) {
    finalizeBtn.disabled = false;
  }
}

// Función para marcar rótulos como impresos. Devuelve true si quedó registrado.
async function markLabelsPrinted(orderId) {
  if (!supabase) {
    supabase = await getSupabase();
  }
  if (!supabase) {
    alert("Error: No se pudo conectar con la base de datos.");
    return false;
  }

  const { error } = await supabase.rpc("rpc_mark_labels_printed", {
    p_order_id: orderId
  });

  if (error) {
    // Si la función RPC no existe, intentar actualizar directamente
    if (error.code === '42883' || error.message?.includes('does not exist')) {
      console.warn("⚠️ Función RPC no existe aún. Intentando actualización directa...");
      const { error: updateError } = await supabase
        .from("orders")
        .update({ labels_printed: true })
        .eq("id", orderId);

      if (updateError) {
        if (updateError.code === '42703') {
          alert("⚠️ La columna 'labels_printed' no existe aún. Por favor ejecuta el script SQL primero:\nsupabase/canonical/16_closed_orders_transport.sql");
          return false;
        }
        console.error("❌ Error marcando rótulos como impresos:", updateError);
        alert("No se pudo marcar los rótulos como impresos.");
        return false;
      }
    } else {
      console.error("❌ Error marcando rótulos como impresos:", error);
      alert("No se pudo marcar los rótulos como impresos: " + (error.message || 'Error desconocido'));
      return false;
    }
  }

  console.log("✅ Rótulos marcados como impresos");
  applyLabelsPrintedLocally(orderId);
  return true;
}

// Función para revertir pedido a estado "picked"
async function revertOrderStatus(orderId) {
  if (!confirm("¿Está seguro que desea volver este pedido al estado 'Apartados'?")) {
    return;
  }

  if (!supabase) {
    supabase = await getSupabase();
  }
  if (!supabase) {
    alert("Error: No se pudo conectar con la base de datos.");
    return;
  }

  // Verificar el estado actual del pedido antes de revertir
  const { data: currentOrder, error: checkError } = await supabase
    .from("orders")
    .select("status")
    .eq("id", orderId)
    .maybeSingle();

  if (checkError) {
    console.error("❌ Error verificando estado del pedido:", checkError);
    alert("Error al verificar el estado del pedido.");
    return;
  }

  if (!currentOrder) {
    alert("No se encontró el pedido.");
    return;
  }

  // No permitir revertir pedidos en devolución
  if (currentOrder.status === 'devolución') {
    alert("No se puede revertir un pedido que está en devolución. Los productos ya fueron devueltos al stock general.");
    return;
  }

  const { error } = await supabase.rpc("rpc_revert_order_to_picked", {
    p_order_id: orderId
  });

  if (error) {
    // Si la función RPC no existe, intentar actualizar directamente
    if (error.code === '42883' || error.message?.includes('does not exist')) {
      console.warn("⚠️ Función RPC no existe aún. Intentando actualización directa...");
      const { error: updateError } = await supabase
        .from("orders")
        .update({ status: 'active', updated_at: new Date().toISOString() })
        .eq("id", orderId);

      if (updateError) {
        console.error("❌ Error revirtiendo pedido:", updateError);
        alert("No se pudo revertir el pedido: " + (updateError.message || 'Error desconocido'));
        return;
      }
    } else {
      console.error("❌ Error revirtiendo pedido:", error);
      alert(error.message || "No se pudo revertir el pedido.");
      return;
    }
  }

  console.log("✅ Pedido revertido correctamente");
  alert("✅ Pedido revertido a estado 'Apartados'.");
  await loadClosedOrders();
}

// Botón "Enviar al local": reabrir closed-orders como pedido operativo en Retiro (Apartados).
async function sendClosedOrderToLocal(orderId) {
  if (!orderId) return;

  const confirmOk = await showConfirmModal({
    title: "Enviar al local",
    message:
      "¿Está seguro que desea enviar este pedido al local (Retiro)? " +
      "El pedido saldrá de cerrados y aparecerá en Apartados de Retiro.",
    confirmLabel: "Enviar",
    cancelLabel: "Cancelar",
  });
  if (!confirmOk) return;

  if (!supabase) {
    supabase = await getSupabase();
  }
  if (!supabase) {
    alert("Error: No se pudo conectar con la base de datos.");
    return;
  }

  const order = orders.find((o) => String(o.id) === String(orderId));
  if (!order) {
    alert("Pedido no encontrado en pantalla.");
    return;
  }

  // 1) Marcar destino Kanban (Retiro / Apartados) con tono naranja.
  let notesObj = {};
  if (order.notes) {
    try {
      notesObj = JSON.parse(order.notes);
    } catch {
      notesObj = {};
    }
  }
  notesObj.kanban_scope = "local_pickup";
  notesObj.retiro_origin = "moved_from_closed";

  const { error: notesError } = await supabase
    .from("orders")
    .update({
      notes: JSON.stringify(notesObj),
      updated_at: new Date().toISOString(),
    })
    .eq("id", orderId);

  if (notesError) {
    console.error("❌ Error actualizando notes para enviar al local:", notesError);
    alert(notesError.message || "No se pudo actualizar el destino del pedido.");
    return;
  }

  // 2) Revertir `status = closed` -> `active` (ítems siguen como picked).
  const { data: currentOrder, error: checkError } = await supabase
    .from("orders")
    .select("status")
    .eq("id", orderId)
    .maybeSingle();

  if (checkError) {
    console.error("❌ Error verificando estado del pedido:", checkError);
    alert(checkError.message || "Error al verificar el pedido.");
    return;
  }

  if (!currentOrder) {
    alert("No se encontró el pedido.");
    return;
  }

  if (currentOrder.status === "devolución") {
    alert(
      "No se puede enviar un pedido en devolución: los productos ya fueron devueltos al stock general."
    );
    return;
  }

  const { error: revertError } = await supabase.rpc("rpc_revert_order_to_picked", {
    p_order_id: orderId,
  });

  if (revertError) {
    // Si la función RPC no existe, intentar actualizar directamente.
    if (
      revertError.code === "42883" ||
      revertError.message?.includes("does not exist")
    ) {
      console.warn("⚠️ rpc_revert_order_to_picked no existe aún. Usando UPDATE directo...");
      const { error: updateError } = await supabase
        .from("orders")
        .update({ status: "active", updated_at: new Date().toISOString() })
        .eq("id", orderId);

      if (updateError) {
        console.error("❌ Error revirtiendo pedido:", updateError);
        alert(updateError.message || "No se pudo reabrir el pedido.");
        return;
      }
    } else {
      console.error("❌ Error revirtiendo pedido:", revertError);
      alert(revertError.message || "No se pudo reabrir el pedido.");
      return;
    }
  }

  alert("✅ Pedido enviado al local (Retiro / Apartados).");
  await loadClosedOrders();
}

/** Confirmación visual del sistema (sin confirm() del navegador). */
function showConfirmModal({
  title = "Confirmar",
  message = "",
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
} = {}) {
  return new Promise((resolve) => {
    const modal = document.getElementById("confirm-action-modal");
    const titleEl = document.getElementById("confirm-action-title");
    const messageEl = document.getElementById("confirm-action-message");
    const okBtn = document.getElementById("confirm-action-ok");
    const cancelBtn = document.getElementById("confirm-action-cancel");
    const closeBtn = document.getElementById("confirm-action-close");

    if (!modal || !titleEl || !messageEl || !okBtn || !cancelBtn) {
      resolve(window.confirm(message));
      return;
    }

    titleEl.textContent = title;
    messageEl.textContent = message;
    okBtn.textContent = confirmLabel;
    cancelBtn.textContent = cancelLabel;
    modal.classList.add("active");

    const cleanup = (result) => {
      modal.classList.remove("active");
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      closeBtn?.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey);
      resolve(result);
    };

    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e) => {
      if (e.target === modal) cleanup(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") cleanup(false);
    };

    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    closeBtn?.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey);
    okBtn.focus();
  });
}

// Función para finalizar pedido (cambiar a "sent")
async function finalizeOrder(orderId) {
  const order = orders.find(o => o.id === orderId);
  if (!order) {
    alert("Pedido no encontrado.");
    return;
  }

  if (!order.labels_printed) {
    alert("⚠️ No se puede finalizar el pedido. Debe imprimir los rótulos primero.");
    return;
  }

  if (!canFinalizeClosedOrder(order)) {
    alert(
      "⚠️ No se puede finalizar el pedido. " +
        (getFulfillmentBlockMessage(
          order,
          canonicalizeTransportName(
            scheduledTransports.find((t) => String(t.id) === String(order.transport_id || ""))?.name || ""
          )
        ) || "Falta confirmación de pago.")
    );
    return;
  }

  const confirmed = await showConfirmModal({
    title: "Finalizar pedido",
    message: "¿Está seguro que desea finalizar este pedido? El pedido se moverá a «Enviados».",
    confirmLabel: "Finalizar",
    cancelLabel: "Cancelar",
  });
  if (!confirmed) return;

  if (!supabase) {
    supabase = await getSupabase();
  }
  if (!supabase) {
    alert("Error: No se pudo conectar con la base de datos.");
    return;
  }

  if (!(await confirmDispatchTotal(supabase, orderId))) return;

  const { error } = await supabase.rpc("rpc_mark_order_as_sent", {
    p_order_id: orderId
  });

  if (error) {
    console.error("❌ Error finalizando pedido:", error);
    alert(error.message || "No se pudo finalizar el pedido.");
    return;
  }

  // Notificación al cliente: pedido empaquetado
  try {
    const customerId = order?.customer_id || (Array.isArray(order?.customers) ? order.customers[0]?.id : order?.customers?.id);
    if (customerId) {
      await supabase.from("customer_notifications").delete().eq("customer_id", customerId).eq("order_id", orderId);
      await supabase.from("customer_notifications").insert({
        customer_id: customerId,
        order_id: orderId,
        type: "ORDER_PACKAGED_TODAY",
        message: "Tu pedido ya fue empaquetado y se enviará hoy al transporte.",
        payload: { action_url: "client/dashboard.html?view=history" },
        read: false,
        read_at: null,
      });
    }
  } catch (e) {
    console.warn("⚠️ No se pudo emitir notificación al cliente:", e);
  }

  console.log("✅ Pedido finalizado correctamente");

  // Seguimiento WhatsApp al finalizar: desactivado por ahora (el flujo real es
  // imprimir papeles → enviar; se retomará en un flujo aparte más adelante).

  await loadClosedOrders();
}

// Función para mostrar detalle del pedido
async function showOrderDetail(orderId) {
  const order = orders.find(o => o.id === orderId);
  if (!order) {
    alert("Pedido no encontrado.");
    return;
  }

  let customer = {};
  if (Array.isArray(order.customers)) {
    customer = order.customers[0] || {};
  } else if (order.customers && typeof order.customers === 'object') {
    customer = order.customers;
  }

  const offersData = await getOffersAndPromotionsForOrder(order);
  const activeItems = getActiveOrderItems(order);

  const {
    shippingAmount,
    discountAmount,
    extrasAmount,
    extrasPercentage,
  } = parseClosedOrderPricingExtras(order);

  const productsSubtotal = activeItems.reduce((sum, item) => {
    return sum + (getClosedOrderUnitPrice(item) * (item.quantity || 0));
  }, 0);

  const itemsHtml = activeItems.map((item) => {
    const promoText = offersData.itemPromos?.get(item.id);
    const offerInfo = offersData.itemOffers?.get(item.id);
    let displayPrice = getClosedOrderUnitPrice(item);
    let originalPrice = null;

    if (promoText) {
      originalPrice = displayPrice;
    } else if (offerInfo) {
      originalPrice = offerInfo.originalPrice;
      displayPrice = offerInfo.offerPrice;
    }

    const subtotal = (item.quantity || 0) * displayPrice;
    const imageHtml = item.imagen
      ? `<img src="${item.imagen}" alt="${item.product_name}" class="item-thumb" onerror="this.remove()" />`
      : "";

    let offerPromoBadge = '';
    if (promoText) {
      offerPromoBadge = `<div style="margin-top: 4px; display: inline-block; padding: 4px 8px; background: #ff9800; color: white; border-radius: 4px; font-size: 11px; font-weight: 600;">${promoText}</div>`;
    } else if (offerInfo) {
      offerPromoBadge = `<div style="margin-top: 4px; display: inline-block; padding: 4px 8px; background: #e74c3c; color: white; border-radius: 4px; font-size: 11px; font-weight: 600;">🔥 Oferta</div>`;
    }

    return `
      <div class="order-item">
        ${imageHtml}
        <div class="item-main">
          <div class="item-name">${item.product_name}</div>
          <div class="item-details">
            Color: ${item.color || "-"} • Talle: ${item.size || "-"} • Cantidad: ${item.quantity || 0}
          </div>
          ${offerPromoBadge}
          <div class="item-price">
            ${originalPrice ? `<span style="text-decoration: line-through; color: #888; font-size: 0.9em; margin-right: 8px;">${formatCurrency(originalPrice * (item.quantity || 0))}</span>` : ''}
            ${formatCurrency(subtotal)}
          </div>
        </div>
      </div>
    `;
  }).join('');

  const amounts = await getClosedOrderAmounts(order, { forceFresh: true });

  const labelIdentity = getOrderCardDisplayIdentity(order, customer);

  const detailHtml = `
    <div>
      <h3>Cliente</h3>
      <p><strong>Nombre:</strong> ${labelIdentity.displayName}</p>
      ${labelIdentity.displayDni ? `<p><strong>DNI:</strong> ${formatDniDisplay(labelIdentity.displayDni)}</p>` : ""}
      ${customer.phone ? `<p><strong>Teléfono:</strong> ${customer.phone}</p>` : ''}
      ${customer.email ? `<p><strong>Email:</strong> ${customer.email}</p>` : ''}
      ${customer.address ? `<p><strong>Dirección:</strong> ${customer.address}</p>` : ''}
      ${(customer.city || customer.province) ? `<p><strong>Ubicación:</strong> ${[customer.city, customer.province].filter(Boolean).join(" - ")}</p>` : ''}
      
      <h3 style="margin-top: 24px;">Productos</h3>
      ${itemsHtml}
      
      <div style="margin-top: 24px; padding-top: 16px; border-top: 2px solid #eee;">
        <div style="display: flex; justify-content: space-between; margin-bottom: 8px;">
          <span>Subtotal productos:</span>
          <strong>${formatCurrency(productsSubtotal)}</strong>
        </div>
        ${shippingAmount > 0 ? `
        <div style="display: flex; justify-content: space-between; margin-bottom: 8px; color: #2196f3;">
          <span>🚚 Envío:</span>
          <strong>${formatCurrency(shippingAmount)}</strong>
        </div>
        ` : ''}
        ${discountAmount > 0 ? `
        <div style="display: flex; justify-content: space-between; margin-bottom: 8px; color: #f44336;">
          <span>💸 Descuento:</span>
          <strong>-${formatCurrency(discountAmount)}</strong>
        </div>
        ` : ''}
        ${extrasAmount > 0 ? `
        <div style="display: flex; justify-content: space-between; margin-bottom: 8px; color: #9c27b0;">
          <span>➕ Extras:</span>
          <strong>${formatCurrency(extrasAmount)}</strong>
        </div>
        ` : ''}
        ${extrasPercentage > 0 ? `
        <div style="display: flex; justify-content: space-between; margin-bottom: 8px; color: #9c27b0;">
          <span>➕ Extras (${extrasPercentage}%):</span>
          <strong>${formatCurrency(productsSubtotal * extrasPercentage / 100)}</strong>
        </div>
        ` : ''}
        ${offersData.totalDiscount > 0 ? `
        <div style="display: flex; justify-content: space-between; margin-bottom: 8px; color: #ff9800;">
          <span>🔥 Descuentos (ofertas/promos):</span>
          <strong>-${formatCurrency(offersData.totalDiscount)}</strong>
        </div>
        ` : ''}
        <div style="display: flex; justify-content: space-between; padding-top: 16px; border-top: 2px solid #CD844D; font-size: 18px; font-weight: 600;">
          <span>${amounts.shipping ? "Total a cobrar:" : "Total:"}</span>
          <span>${formatCurrency(amounts.total)}</span>
        </div>
        ${amounts.shipping ? `<div style="text-align: right; font-size: 13px; color: #666;">Productos ${formatCurrency(amounts.products)} + envío Correo ${formatCurrency(amounts.shipping)}</div>` : ""}
        ${closedAmountsWarningHtml(amounts)}
        ${informedTotalHtml(order.id, evaluateInformedTotal(closedNotices.get(order.id), amounts))}
      </div>
    </div>
  `;

  const modalBody = document.getElementById("detail-modal-body");
  if (modalBody) {
    modalBody.innerHTML = detailHtml;
  }

  const modal = document.getElementById("detail-modal");
  if (modal) {
    modal.classList.add("active");
  }
}

// ============================================================================
// Funciones de impresión de ticket para pedidos cerrados
// ============================================================================

/**
 * Construye el ticket en formato ESC/POS a partir de los datos del pedido
 * @param {Object} order - Objeto del pedido completo
 * @returns {Promise<string>} Ticket formateado en texto plano
 */
async function buildEscposTicketOrder(order) {
  const items = getActiveOrderItems(order);
  
  // Obtener cliente (puede ser objeto o array)
  let customer = null;
  if (Array.isArray(order.customers)) {
    customer = order.customers[0] || null;
  } else if (order.customers && typeof order.customers === 'object') {
    customer = order.customers;
  }

  // notes.shipping y/o correo_shipping_cost (Correo Argentino vía rpc_set_correo_shipping_cost)
  const {
    shippingAmount,
    discountAmount,
    extrasAmount,
    extrasPercentage,
  } = parseClosedOrderPricingExtras(order);

  // Obtener descuentos de ofertas/promociones
  let offersData = { totalDiscount: 0 };
  try {
    offersData = await getOffersForOrderCached(order);
  } catch (e) {
    console.warn('Error obteniendo descuentos de ofertas:', e);
  }

  // Formatear fecha y hora
  const orderDate = new Date(order.created_at);
  const dateStr = orderDate.toLocaleDateString('es-AR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: TIMEZONE_BUENOS_AIRES,
  });
  const timeStr = orderDate.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: TIMEZONE_BUENOS_AIRES,
  });

  let ticket = [];

  // Encabezado centrado (sin líneas vacías al inicio)
  ticket.push(center("FYL moda"));
  ticket.push("-".repeat(TICKET_WIDTH));
  ticket.push("");

  // Datos del pedido
  ticket.push(`Pedido: ${order.order_number || order.id}`);
  ticket.push(`Fecha: ${dateStr}`);
  ticket.push(`Hora: ${timeStr}`);
  if (customer) {
    // Obtener nombre del cliente (usar full_name, name, o first_name + last_name)
    let customerName = customer.full_name || customer.name || '';
    if (!customerName) {
      customerName = `${customer.first_name || ''} ${customer.last_name || ''}`.trim();
    }
    customerName = customerName.trim();
    
    if (customerName) {
      const maxNameLength = TICKET_WIDTH - 9; // "Cliente: " = 9 caracteres
      ticket.push(`Cliente: ${customerName.substring(0, maxNameLength)}`);
    }
  }
  ticket.push("");
  ticket.push("-".repeat(TICKET_WIDTH));

  // Sección DETALLE DEL PEDIDO (centrada)
  ticket.push(center("DETALLE DEL PEDIDO"));
  ticket.push("-".repeat(TICKET_WIDTH));

  // Cabecera de columnas con anchos: Producto 22, Cant 4, Precio 8, Total 8
  const colProducto = 22;
  const colCant = 4;
  const colPrecio = 8;
  const colTotal = 8;

  const header = padRight("Producto", colProducto) +
    padLeft("Cant", colCant) +
    padLeft("Precio", colPrecio) +
    padLeft("Total", colTotal);
  ticket.push(header);
  ticket.push("-".repeat(TICKET_WIDTH));

  // Items del pedido
  items.forEach(item => {
    const price = getClosedOrderUnitPrice(item);
    const qty = parseInt(item.quantity || 0);
    const total = price * qty;

    // Nombre del producto (truncar a 22 caracteres)
    let productName = `${item.product_name || 'N/A'}`;
    if (item.color) productName += ` - ${item.color}`;
    if (item.size) productName += ` (${item.size})`;

    // Truncar a 22 caracteres
    const name = productName.slice(0, colProducto);

    // Formatear valores
    const qtyStr = padLeft(String(qty), colCant);
    const priceStr = `$${price.toLocaleString('es-AR')}`;
    const totalStr = `$${total.toLocaleString('es-AR')}`;
    const priceFormatted = padLeft(priceStr, colPrecio);
    const totalFormatted = padLeft(totalStr, colTotal);

    // Línea del item con columnas alineadas
    ticket.push(
      padRight(name, colProducto) +
      qtyStr +
      priceFormatted +
      totalFormatted
    );
  });

  ticket.push("-".repeat(TICKET_WIDTH));
  ticket.push("");

  // Subtotal productos (excluye cancelados, igual criterio que el descuento de ofertas/promos
  // calculado en offersData, para que el TOTAL de abajo sea consistente)
  const productsSubtotal = items.reduce((sum, item) => {
      const price = getClosedOrderUnitPrice(item);
      const qty = parseInt(item.quantity || 0);
      return sum + (price * qty);
    }, 0);

  // Envío (si existe)
  if (shippingAmount > 0) {
    ticket.push(`Envio: ${padLeft(`$${shippingAmount.toLocaleString('es-AR')}`, TICKET_WIDTH - 7)}`);
    ticket.push("");
  }

  // Descuento (si existe)
  if (discountAmount > 0) {
    ticket.push(`Descuento: ${padLeft(`-$${discountAmount.toLocaleString('es-AR')}`, TICKET_WIDTH - 11)}`);
    ticket.push("");
  }

  // Extras (si existen)
  if (extrasAmount > 0) {
    ticket.push(`Extras: ${padLeft(`$${extrasAmount.toLocaleString('es-AR')}`, TICKET_WIDTH - 8)}`);
    ticket.push("");
  }

  // Extras porcentuales (si existen)
  if (extrasPercentage > 0) {
    const extrasPercentAmount = productsSubtotal * extrasPercentage / 100;
    ticket.push(`Extras (${extrasPercentage}%): ${padLeft(`$${extrasPercentAmount.toLocaleString('es-AR')}`, TICKET_WIDTH - 18)}`);
    ticket.push("");
  }

  // Descuentos de ofertas/promociones (si existen)
  if (offersData.totalDiscount > 0) {
    ticket.push(`Descuentos (ofertas): ${padLeft(`-$${offersData.totalDiscount.toLocaleString('es-AR')}`, TICKET_WIDTH - 22)}`);
    ticket.push("");
  }

  const { total: totalAmount } = await requireClosedOrderAmounts(order);
  const totalStr = `$${totalAmount.toLocaleString('es-AR')}`;
  ticket.push(padLeft(`TOTAL: ${totalStr}`, TICKET_WIDTH));
  ticket.push("");

  // Footer: DOCUMENTO NO VALIDO / COMO FACTURA
  ticket.push("-".repeat(TICKET_WIDTH));
  ticket.push(center("DOCUMENTO NO VALIDO"));
  ticket.push(center("COMO FACTURA"));
  ticket.push("");

  return ticket.join("\n");
}

/**
 * Imprime el ticket del pedido usando GZ
 * @param {Object} order - Objeto del pedido completo
 * @returns {Promise<void>}
 */
async function printOrderTicketWithQZ(order) {
  // Verificar si QZ está disponible antes de intentar
  if (typeof qz === 'undefined' || !qz) {
    throw new Error("GZ no está disponible");
  }

  try {
    const t0 = performance.now();

    // Conectar al agente de impresión
    await qzConnect();

    // Obtener configuración de impresora POS-80 específicamente para tickets
    const config = await qzGetPrinterConfigPos80();
    const t1 = performance.now();

    // Construir ticket de texto
    const ticketText = await buildEscposTicketOrder(order);
    const t2 = performance.now();

    // Preparar datos: reset de impresora + ticket de texto + corte total.
    // (El ticket ya no lleva QR: no se usaba y obligaba a descargar una imagen de internet.)
    const data = [
      "\x1B\x40" + ticketText,
      "\x1D\x56\x42\x00",   // GS V 66 0
    ];

    console.log("[QZ] print requested");
    await qz.print(config, data);
    const t3 = performance.now();
    console.log("✅ Ticket del pedido enviado a impresora");
    console.log(
      `[TICKET TIMING] impresora=${Math.round(t1 - t0)}ms armado=${Math.round(t2 - t1)}ms envio=${Math.round(t3 - t2)}ms total=${Math.round(t3 - t0)}ms`
    );

  } catch (error) {
    clearPrinterNameCache();
    console.error("❌ Error imprimiendo ticket:", error);
    throw error;
  }
}

/**
 * Imprime el ticket del pedido directamente usando GZ
 * @param {Object} order - Objeto del pedido completo
 * @returns {Promise<void>}
 */
async function printOrderTicketDirectly(order) {
  // Verificar que GZ esté disponible
  if (typeof qz === 'undefined' || !qz || !qz.websocket) {
    alert("⚠️ GZ no está disponible. Verificá que gz-agent.exe esté corriendo en esta PC para imprimir tickets.");
    return;
  }

  try {
    await printOrderTicketWithQZ(order);
  } catch (error) {
    console.error("❌ Error al imprimir ticket:", error);
    throw error;
  }
}

// Marca "Ticket impreso" en el pedido actual (memoria) y en su tarjeta, si está en pantalla.
// Se busca la tarjeta por id (no por referencia): la lista se recarga después de imprimir rótulos.
function markTicketPrintedUI(orderId) {
  const current = orders.find((o) => o.id === orderId);
  if (current) current.ticket_printed = true;

  const orderCard = document.querySelector(`.order-card[data-order-id="${orderId}"]`);
  const ticketBadge = orderCard?.querySelector('.labels-printed-badge:last-of-type');
  if (ticketBadge) {
    ticketBadge.className = 'labels-printed-badge printed';
    ticketBadge.style.marginTop = '8px';
    ticketBadge.textContent = '✅ Ticket impreso';
  }
}

// Función para adjuntar manejadores de eventos
function attachEventHandlers() {
  document.querySelectorAll(".label-name-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();

      const orderId = btn.dataset.orderId;
      const nameIndex = Number(btn.dataset.nameIndex);
      if (!orderId || !nameIndex) return;

      btn.disabled = true;
      try {
        await setOrderLabelNameSelection(orderId, nameIndex);
      } catch (error) {
        console.error("Error al cambiar nombre del rótulo:", error);
        alert("Error al cambiar el nombre: " + (error.message || "Error desconocido"));
      } finally {
        btn.disabled = false;
      }
    });
  });

  // Selector de transporte - usar event delegation para evitar problemas con recargas
  document.querySelectorAll('.transport-select').forEach(select => {
    // Remover listeners anteriores si existen
    const newSelect = select.cloneNode(true);
    select.parentNode.replaceChild(newSelect, select);

    newSelect.addEventListener('change', async (e) => {
      const orderId = e.target.dataset.orderId;
      let customerId = e.target.dataset.customerId;
      const transportId = e.target.value || null;

      // Si no hay customerId en el dataset, intentar obtenerlo del pedido
      if (!customerId) {
        const order = orders.find(o => o.id === orderId);
        if (order) {
          customerId = order.customer_id;
        }
      }

      if (!customerId) {
        console.error("❌ Error: customerId no encontrado. OrderId:", orderId, "Dataset:", e.target.dataset);
        alert("Error: No se pudo identificar al cliente. Por favor, recarga la página.");
        // Restaurar valor anterior
        const order = orders.find(o => o.id === orderId);
        if (order) {
          const customer = order.customers;
          const currentTransportId = (customer && typeof customer === 'object' && !Array.isArray(customer) ? customer.transport_id : null) ||
            (Array.isArray(customer) && customer.length > 0 ? customer[0].transport_id : null);
          e.target.value = currentTransportId || '';
        }
        return;
      }

      console.log("💾 Guardando transporte para cliente:", customerId, "Transporte:", transportId);

      // Deshabilitar el select mientras se guarda
      e.target.disabled = true;
      const originalValue = e.target.value;

      try {
        const success = await saveTransport(customerId, transportId);
        if (!success) {
          // Si falla, restaurar el valor anterior
          e.target.value = originalValue;
        } else {
          console.log("✅ Transporte guardado exitosamente");
        }
      } catch (error) {
        console.error("❌ Error al guardar transporte:", error);
        e.target.value = originalValue;
        alert("Error al guardar el transporte: " + (error.message || 'Error desconocido'));
      } finally {
        e.target.disabled = false;
      }
    });
  });

  // Botón crear transporte
  document.querySelectorAll('[data-create-transport]').forEach(btn => {
    btn.addEventListener('click', () => {
      const modal = document.getElementById("transport-modal");
      if (modal) {
        modal.classList.add("active");
        modal.dataset.orderId = btn.dataset.createTransport;
      }
    });
  });

  // Controles de rótulos
  document.querySelectorAll('.btn-labels-decrease').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.orderId;
      const input = document.querySelector(`.labels-count-input[data-order-id="${orderId}"]`);
      if (input) {
        const currentValue = parseInt(input.value) || 1;
        const newValue = Math.max(1, currentValue - 1);
        input.value = newValue;
        await updateLabelsCount(orderId, newValue);
      }
    });
  });

  document.querySelectorAll('.btn-labels-increase').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.orderId;
      const input = document.querySelector(`.labels-count-input[data-order-id="${orderId}"]`);
      if (input) {
        const currentValue = parseInt(input.value) || 1;
        const newValue = currentValue + 1;
        input.value = newValue;
        await updateLabelsCount(orderId, newValue);
      }
    });
  });

  document.querySelectorAll('.labels-count-input').forEach(input => {
    input.addEventListener('change', async (e) => {
      const orderId = e.target.dataset.orderId;
      const value = parseInt(e.target.value) || 1;
      const validValue = Math.max(1, value);
      e.target.value = validValue;
      await updateLabelsCount(orderId, validValue);
    });
  });

  // Botón imprimir rótulos
  document.querySelectorAll('[data-print-labels]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.printLabels;
      const order = orders.find(o => o.id === orderId);

      if (!order) {
        alert("Pedido no encontrado.");
        return;
      }

      // Validar que el pedido tenga un transporte asignado
      let customer = {};
      if (Array.isArray(order.customers)) {
        customer = order.customers[0] || {};
      } else if (order.customers && typeof order.customers === 'object') {
        customer = order.customers;
      }

      // Obtener transport_id del cliente o del pedido (misma lógica que prepareShippingLabelFromOrder)
      const transportId = (customer.transport_id !== undefined ? customer.transport_id : null) ||
        (order.transport_id !== undefined ? order.transport_id : null);

      // Verificar que exista un transporte asignado
      if (!transportId) {
        alert("⚠️ No se puede imprimir el rótulo: el pedido debe tener un transporte asignado. Por favor, asigne un transporte al cliente antes de imprimir.");
        return;
      }

      // Verificar que el transporte exista en scheduledTransports
      const transport = scheduledTransports.find(t => t.id === transportId);
      if (!transport) {
        alert("⚠️ No se puede imprimir el rótulo: el transporte asignado no es válido o ha sido eliminado. Por favor, asigne un transporte válido al cliente antes de imprimir.");
        return;
      }

      // Verificar que GZ esté disponible
      if (typeof qz === 'undefined' || !qz || !qz.websocket) {
        alert("⚠️ GZ no está disponible. Verificá que gz-agent.exe esté corriendo en esta PC para imprimir rótulos.");
        return;
      }

      const printBtn = e.currentTarget;
      if (printBtn.disabled) return;
      const printBtnLabel = printBtn.textContent;
      printBtn.disabled = true;
      printBtn.textContent = 'Imprimiendo...';

      try {
        // Cantidad = lo que se ve en pantalla, ya guardada (espera guardados en curso)
        const labelsCount = await resolveLabelsCountForPrint(order);
        if (labelsCount === null) return;

        const shippingLabel = await prepareOrderShippingLabel(orderId);

        // Validar datos mínimos
        if (!shippingLabel.fullName || shippingLabel.fullName === "Cliente sin nombre") {
          if (!confirm("⚠️ El cliente no tiene nombre completo. ¿Deseas continuar con la impresión?")) {
            return;
          }
        }

        // Imprimir rótulos
        const printSuccess = await printTscShippingLabel(shippingLabel, labelsCount);

        if (printSuccess) {
          await markLabelsPrinted(orderId);
          await afterLabelPrintSuccess(order);
        }
      } catch (error) {
        console.error("❌ Error al imprimir rótulos:", error);
        alert("Error al imprimir los rótulos: " + (error.message || "Error desconocido"));
      } finally {
        // El botón puede haber sido reemplazado si la lista se recargó
        if (printBtn.isConnected) {
          printBtn.disabled = false;
          printBtn.textContent = printBtnLabel;
        }
      }
    });
  });

  // Botón ver detalle
  document.querySelectorAll('[data-show-detail]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.showDetail;
      await showOrderDetail(orderId);
    });
  });

  // Botón revertir pedido
  document.querySelectorAll('[data-revert-order]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.revertOrder;
      await revertOrderStatus(orderId);
    });
  });

  // Botón enviar al local (closed-orders -> Retiro Apartados)
  document.querySelectorAll('[data-send-closed-to-local]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = btn.dataset.sendClosedToLocal;
      await sendClosedOrderToLocal(orderId);
    });
  });

  // Botón finalizar pedido
  document.querySelectorAll('[data-finalize-order]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.finalizeOrder;
      await finalizeOrder(orderId);
    });
  });

  document.querySelectorAll('[data-switch-cod-payment]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.switchCodPayment;
      if (!orderId || e.target.disabled) return;
      await handleSwitchCodToPagado(orderId);
    });
  });

  // Botón imprimir ticket
  document.querySelectorAll('[data-print-ticket]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.printTicket;
      const order = orders.find(o => o.id === orderId);

      if (!order) {
        alert("Pedido no encontrado.");
        return;
      }

      // Evitar doble clic: cada clic extra imprime otro ticket
      const printBtn = e.currentTarget;
      if (printBtn.disabled) return;
      const printBtnLabel = printBtn.textContent;
      printBtn.disabled = true;
      printBtn.textContent = 'Imprimiendo...';

      try {
        await printOrderTicketDirectly(order);
        markTicketPrintedUI(orderId);
      } catch (error) {
        console.error("❌ Error al imprimir ticket:", error);
        alert("Error al imprimir el ticket: " + (error.message || "Error desconocido"));
      } finally {
        if (printBtn.isConnected) {
          printBtn.disabled = false;
          printBtn.textContent = printBtnLabel;
        }
      }
    });
  });

  // Botón imprimir todo (rótulos + ticket)
  document.querySelectorAll('[data-print-all]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const orderId = e.target.dataset.printAll;
      const order = orders.find(o => o.id === orderId);

      if (!order) {
        alert("Pedido no encontrado.");
        return;
      }

      let labelsSuccess = false;
      let ticketSuccess = false;

      // Evitar doble clic y mostrar que está trabajando
      const printAllBtn = e.currentTarget;
      if (printAllBtn.disabled) return;
      printAllBtn.disabled = true;
      printAllBtn.textContent = 'Imprimiendo...';

      try {
        // Sin total verificado no se imprime nada (rótulo y ticket llevan el monto).
        await requireClosedOrderAmounts(order);

        // 1) Rótulos: solo impresión local (nada de red entre rótulo y ticket)
        try {
          // Validar que el pedido tenga un transporte asignado
          let customer = {};
          if (Array.isArray(order.customers)) {
            customer = order.customers[0] || {};
          } else if (order.customers && typeof order.customers === 'object') {
            customer = order.customers;
          }

          const transportId = (customer.transport_id !== undefined ? customer.transport_id : null) ||
            (order.transport_id !== undefined ? order.transport_id : null);

          if (!transportId) {
            throw new Error("El pedido debe tener un transporte asignado para imprimir rótulos.");
          }

          const transport = scheduledTransports.find(t => t.id === transportId);
          if (!transport) {
            throw new Error("El transporte asignado no es válido.");
          }

          if (typeof qz === 'undefined' || !qz || !qz.websocket) {
            throw new Error("GZ no está disponible.");
          }

          // Cantidad = lo que se ve en pantalla, ya guardada (espera guardados en curso)
          const labelsCount = await resolveLabelsCountForPrint(order);
          if (labelsCount === null) {
            throw new Error("No se pudo confirmar la cantidad de rótulos.");
          }

          const shippingLabel = await prepareOrderShippingLabel(orderId);
          labelsSuccess = await printTscShippingLabel(shippingLabel, labelsCount);
        } catch (error) {
          console.error("❌ Error al imprimir rótulos:", error);
          // Continuar con el ticket aunque falle los rótulos
        }

        // 2) Ticket: se manda enseguida, sin esperar el registro en la base
        try {
          await printOrderTicketDirectly(order);
          ticketSuccess = true;
          markTicketPrintedUI(orderId);
        } catch (error) {
          console.error("❌ Error al imprimir ticket:", error);
        }

        // 3) Registro: con todo ya impreso, marcar rótulos y rotar nombre.
        // markLabelsPrinted ya no recarga la lista: habilita "Finalizar" al instante.
        if (labelsSuccess) {
          try {
            await markLabelsPrinted(orderId);
            await afterLabelPrintSuccess(order);
          } catch (error) {
            console.error("❌ Error registrando rótulos impresos:", error);
          }
        }

        // Mostrar resultado
        if (labelsSuccess && ticketSuccess) {
          // Ambos exitosos - no mostrar alert, solo los badges
        } else if (labelsSuccess || ticketSuccess) {
          alert(`Se imprimió ${labelsSuccess ? 'rótulos' : ''}${labelsSuccess && ticketSuccess ? ' y ' : ''}${ticketSuccess ? 'ticket' : ''}, pero hubo un error con ${!labelsSuccess ? 'rótulos' : 'ticket'}.`);
        } else {
          alert("Error al imprimir. Verificá que gz-agent.exe esté corriendo en esta PC y que el pedido tenga transporte asignado.");
        }

      } catch (error) {
        console.error("❌ Error al imprimir:", error);
        alert("Error al imprimir: " + (error.message || "Error desconocido"));
      } finally {
        // Rehabilitar el botón (puede haber sido reemplazado si la lista se recargó)
        if (printAllBtn.isConnected) {
          printAllBtn.disabled = false;
          printAllBtn.textContent = 'Imprimir todo';
        }
      }
    });
  });
}

async function loadCorreoPendingOrders() {
  if (!supabase) supabase = await getSupabase();
  if (!supabase) return [];

  const { data, error } = await supabase.rpc("rpc_list_correo_pending_shipping_cost");
  if (error) {
    console.error("Error cargando pedidos correo pendientes:", error);
    return [];
  }
  const rows = data?.orders;
  return Array.isArray(rows) ? rows : [];
}

function updateCorreoBtnBadge(count) {
  const btn = document.getElementById("correo-btn");
  const badge = document.getElementById("correo-btn-badge");
  if (!btn || !badge) return;

  const n = Math.max(0, Number(count) || 0);
  badge.textContent = String(n);
  badge.setAttribute("aria-hidden", n > 0 ? "false" : "true");
  btn.classList.toggle("correo-btn--has-pending", n > 0);
  btn.setAttribute(
    "aria-label",
    n > 0
      ? `Correo Argentino: ${n} pendiente${n === 1 ? "" : "s"} de costo de envío`
      : "Correo Argentino pendientes"
  );
}

async function refreshCorreoBtnBadge() {
  const pending = await loadCorreoPendingOrders();
  updateCorreoBtnBadge(pending.length);
  return pending;
}

function formatCurrencyInputPreview(value) {
  const n = parseARSNumber(value);
  if (!Number.isFinite(n) || n <= 0) return "";
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    maximumFractionDigits: 0,
  }).format(n);
}

async function renderCorreoPendingList() {
  const container = document.getElementById("correo-pending-list");
  if (!container) return;

  container.innerHTML = `<p style="color:#666;">Cargando…</p>`;
  const pending = await loadCorreoPendingOrders();
  updateCorreoBtnBadge(pending.length);

  if (!pending.length) {
    container.innerHTML = `<p style="color:#666;">No hay pedidos de Correo Argentino pendientes de costo de envío.</p>`;
    return;
  }

  container.innerHTML = pending
    .map((row) => {
      const label = row.customer_name || "Cliente";
      const num = row.order_number ? `#${row.order_number}` : row.order_id?.substring(0, 8) || "";
      return `
        <div class="correo-pending-item" data-order-id="${row.order_id}">
          <div class="correo-pending-item__name">${label} ${num ? `<span style="color:#666;font-weight:500;">${num}</span>` : ""}</div>
          <input type="text" class="correo-pending-item__cost" placeholder="$15.000" inputmode="decimal" aria-label="Costo envío" />
          <button type="button" class="btn btn-primary correo-set-cost-btn" data-order-id="${row.order_id}">Aceptar</button>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".correo-pending-item__cost").forEach((input) => {
    input.addEventListener("blur", () => {
      const preview = formatCurrencyInputPreview(input.value);
      if (preview) input.value = preview.replace(/\s/g, "");
    });
  });

  container.querySelectorAll(".correo-set-cost-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const orderId = btn.dataset.orderId;
      const item = btn.closest(".correo-pending-item");
      const input = item?.querySelector(".correo-pending-item__cost");
      const cost = parseARSNumber(input?.value || "");
      if (!Number.isFinite(cost) || cost <= 0) {
        alert("Ingresá un costo de envío válido (ej. $15.000).");
        return;
      }
      btn.disabled = true;
      btn.textContent = "Guardando…";
      try {
        const { error } = await supabase.rpc("rpc_set_correo_shipping_cost", {
          p_order_id: orderId,
          p_cost: cost,
        });
        if (error) throw error;
        await loadClosedOrders();
        await renderCorreoPendingList();
      } catch (err) {
        console.error(err);
        alert(err.message || "No se pudo guardar el costo de envío.");
        btn.disabled = false;
        btn.textContent = "Aceptar";
      }
    });
  });
}

function setupCorreoModal() {
  const correoBtn = document.getElementById("correo-btn");
  const correoModal = document.getElementById("correo-modal");
  const closeCorreoModal = document.getElementById("close-correo-modal");

  if (correoBtn && correoModal) {
    correoBtn.addEventListener("click", async () => {
      correoModal.classList.add("active");
      await renderCorreoPendingList();
    });
  }

  if (closeCorreoModal && correoModal) {
    closeCorreoModal.addEventListener("click", () => {
      correoModal.classList.remove("active");
      void refreshCorreoBtnBadge();
    });
  }

  if (correoModal) {
    correoModal.addEventListener("click", (e) => {
      if (e.target === correoModal) {
        correoModal.classList.remove("active");
        void refreshCorreoBtnBadge();
      }
    });
  }

  void refreshCorreoBtnBadge();
}

// Función para configurar modales
function setupModals() {
  // Modal de detalle
  const detailModal = document.getElementById("detail-modal");
  const closeDetailModal = document.getElementById("close-detail-modal");
  if (closeDetailModal) {
    closeDetailModal.addEventListener('click', () => {
      if (detailModal) detailModal.classList.remove("active");
    });
  }
  if (detailModal) {
    detailModal.addEventListener('click', (e) => {
      if (e.target === detailModal) {
        detailModal.classList.remove("active");
      }
    });
  }

  // Modal de transporte
  const transportModal = document.getElementById("transport-modal");
  const cancelTransportModal = document.getElementById("cancel-transport-modal");
  const saveTransportModal = document.getElementById("save-transport-modal");
  const newTransportName = document.getElementById("new-transport-name");
  const newTransportDetails = document.getElementById("new-transport-details");

  if (cancelTransportModal) {
    cancelTransportModal.addEventListener('click', () => {
      if (transportModal) {
        transportModal.classList.remove("active");
        if (newTransportName) newTransportName.value = '';
        if (newTransportDetails) newTransportDetails.value = '';
      }
    });
  }

  if (saveTransportModal) {
    saveTransportModal.addEventListener('click', async () => {
      const name = newTransportName?.value?.trim();
      const details = newTransportDetails?.value?.trim();

      if (!name) {
        alert("El nombre del transporte es requerido.");
        return;
      }

      const transport = await createNewTransport(name, details);
      if (transport) {
        if (transportModal) {
          const orderId = transportModal.dataset.orderId;
          if (orderId) {
            const order = orders.find(o => o.id === orderId);
            if (order) {
              const customerId = order.customer_id;
              await saveTransport(customerId, transport.id);
            }
          }
          transportModal.classList.remove("active");
          if (newTransportName) newTransportName.value = '';
          if (newTransportDetails) newTransportDetails.value = '';
        }
      }
    });
  }

  if (transportModal) {
    transportModal.addEventListener('click', (e) => {
      if (e.target === transportModal) {
        transportModal.classList.remove("active");
        if (newTransportName) newTransportName.value = '';
        if (newTransportDetails) newTransportDetails.value = '';
      }
    });
  }
}

// Variable para debounce de recargas
let reloadDebounce = null;

// Función para configurar suscripción en tiempo real
function setupRealtimeSubscription() {
  if (!supabase) {
    console.warn("⚠️ Supabase no disponible para suscripción en tiempo real");
    return;
  }

  // Evitar múltiples suscripciones
  if (isRealtimeSubscribed && realtimeSubscription) {
    console.log("ℹ️ Suscripción en tiempo real ya está activa");
    return;
  }

  // Limpiar suscripción anterior si existe
  if (realtimeSubscription) {
    try {
      supabase.removeChannel(realtimeSubscription);
      realtimeSubscription = null;
      isRealtimeSubscribed = false;
    } catch (error) {
      console.warn("⚠️ Error al limpiar suscripción anterior:", error);
    }
  }

  // Crear nueva suscripción
  const channel = supabase
    .channel("closed-orders-changes", {
      config: {
        broadcast: { self: false }
      }
    });

  // Suscripción a cambios en orders (solo pedidos cerrados)
  channel.on(
    "postgres_changes",
    {
      event: "*",
      schema: "public",
      table: "orders",
      filter: "status=eq.closed"
    },
    async (payload) => {
      console.log("🔄 Cambio en pedidos cerrados detectado:", payload.eventType);
      // Debounce para evitar recargas excesivas
      if (reloadDebounce) clearTimeout(reloadDebounce);
      reloadDebounce = setTimeout(async () => {
        await loadClosedOrders();
      }, 500);
    }
  );

  // Suscripción a cambios en order_items (solo si afectan pedidos cerrados)
  channel.on(
    "postgres_changes",
    {
      event: "*",
      schema: "public",
      table: "order_items",
    },
    async (payload) => {
      console.log("🔄 Cambio en items de pedidos detectado:", payload.eventType);
      // Verificar si el pedido está cerrado antes de recargar
      if (reloadDebounce) clearTimeout(reloadDebounce);
      reloadDebounce = setTimeout(async () => {
        // Solo recargar si hay pedidos cerrados
        const hasClosedOrders = orders.some(o => o.status === 'closed');
        if (hasClosedOrders) {
          await loadClosedOrders();
        }
      }, 500);
    }
  );

  // Suscripción a cambios en transports (solo si la tabla existe)
  // Intentar suscribirse, pero no fallar si la tabla no existe
  try {
    channel.on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "transports",
      },
      async (payload) => {
        console.log("🔄 Cambio en transportes detectado:", payload.eventType);
        if (reloadDebounce) clearTimeout(reloadDebounce);
        reloadDebounce = setTimeout(async () => {
          await loadScheduledTransports();
          await loadClosedOrders();
        }, 500);
      }
    );
  } catch (error) {
    // Si la tabla no existe, simplemente no suscribirse a ella
    console.warn("⚠️ No se pudo suscribir a cambios en transports (tabla puede no existir):", error.message);
  }

  // Suscribirse al canal
  realtimeSubscription = channel.subscribe((status, err) => {
    if (status === "SUBSCRIBED") {
      console.log("✅ Suscripción en tiempo real activa");
      isRealtimeSubscribed = true;
    } else if (status === "CHANNEL_ERROR") {
      console.error("❌ Error en suscripción en tiempo real:", err);
      isRealtimeSubscribed = false;
      // Intentar reconectar después de un delay (solo si no hay otra suscripción activa)
      setTimeout(() => {
        if (!isRealtimeSubscribed) {
          console.log("🔄 Intentando reconectar suscripción en tiempo real...");
          setupRealtimeSubscription();
        }
      }, 5000);
    } else if (status === "TIMED_OUT") {
      console.warn("⚠️ Suscripción en tiempo real expiró, reconectando...");
      isRealtimeSubscribed = false;
      setTimeout(() => {
        if (!isRealtimeSubscribed) {
          setupRealtimeSubscription();
        }
      }, 2000);
    } else if (status === "CLOSED") {
      console.warn("⚠️ Suscripción en tiempo real cerrada");
      isRealtimeSubscribed = false;
    }
  });
}

// Función de inicialización
async function initClosedOrders() {
  try {
    supabase = await getSupabase();

    if (!supabase) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      supabase = window.supabase;

      if (!supabase) {
        console.error("❌ Supabase no disponible");
        alert("Error: Supabase no disponible. Por favor, recarga la página.");
        return;
      }
    }

    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      window.location.href = "index.html";
      return;
    }

    const isAdmin = await verifyAdminAuth();

    if (!isAdmin) {
      window.location.href = "index.html";
      return;
    }

    // Cargar transportes (puede fallar si la tabla no existe, pero no es crítico)
    await loadScheduledTransports();
    if (scheduledTransports.length === 0) {
      console.warn("⚠️ No hay transportes disponibles. La tabla puede no existir aún.");
    }

    // Cargar pedidos cerrados
    await loadClosedOrders();
    setupSearchControls();
    setupModals();
    setupCorreoModal();
    setupPrintListsModal();
    setupRealtimeSubscription();
  } catch (error) {
    console.error("❌ Error inicializando módulo de pedidos cerrados:", error);
    const container = document.getElementById("orders-content");
    if (container) {
      container.innerHTML = `
        <div class="empty-orders">
          <h2>Error al inicializar</h2>
          <p>${error.message || 'Error desconocido'}</p>
          <p style="margin-top: 16px; font-size: 14px; color: #666;">
            ⚠️ Si ves errores sobre tablas o columnas inexistentes, ejecuta el script SQL:<br/>
            <code style="background: #f0f0f0; padding: 4px 8px; border-radius: 4px;">supabase/canonical/16_closed_orders_transport.sql</code>
          </p>
        </div>
      `;
    }
  }
}

// Limpiar suscripción al cerrar
window.addEventListener("beforeunload", () => {
  if (realtimeSubscription && supabase) {
    try {
      supabase.removeChannel(realtimeSubscription);
      realtimeSubscription = null;
      isRealtimeSubscribed = false;
    } catch (error) {
      console.warn("⚠️ Error al limpiar suscripción:", error);
    }
  }
  if (reloadDebounce) {
    clearTimeout(reloadDebounce);
  }
});

// Variables para la funcionalidad de Imprimir Listas
let currentOrdersList = [];
let currentTransportName = "";
let currentFilterDate = "";
let currentFilterTransportId = "";

const SHIPPING_LIST_CHECKS_STORAGE_PREFIX = "fyl-shipping-list-checks";

// En producción reemplazar por la URL real del servidor Express (ver backend/README)
const INVOICE_BACKEND_URL = "http://localhost:3636";

function calcularMontoFacturar(totalAmount, invoiceFullAmount) {
  const total = Number(totalAmount);
  if (invoiceFullAmount) {
    // Cliente marcado para facturar el 100% del pedido: se declara el total real,
    // redondeado a 2 decimales (sin el redondeo hacia arriba a la centena del 30%).
    return Math.round(total * 100) / 100;
  }
  const monto30 = total * 0.30;
  return Math.ceil(monto30 / 100) * 100;
}

function detectarTipoFactura(docStr, invoiceAlwaysA) {
  if (invoiceAlwaysA) return "A";
  const digits = String(docStr || "").replace(/\D/g, "");
  return digits.length === 11 ? "A" : "B";
}

function setBtnFacturarState(btn, state) {
  if (!btn) return;
  btn.disabled = state === "loading";
  btn.classList.remove("state-loading", "state-success", "state-error");
  btn.classList.add(`state-${state}`);
  const icons = { loading: "⏳", success: "✅", error: "❌" };
  const labels = { loading: "Generando...", success: "Facturado", error: "Error" };
  btn.innerHTML = `${icons[state]} ${labels[state]}`;
  // "success" queda en verde de forma permanente (marca visual de "ya facturado").
  // Solo "error" se revierte, para permitir reintentar.
  if (state === "error") {
    setTimeout(() => {
      btn.disabled = false;
      btn.classList.remove("state-loading", "state-success", "state-error");
      btn.innerHTML = "Facturar";
    }, 4000);
  }
}

// Consulta qué pedidos de la lista ya tienen factura emitida (tabla invoices) y
// pinta esos botones en verde desde el renderizado, sin esperar a que alguien
// clickee. Así el estado "ya facturado" es visible para cualquier admin/dispositivo,
// no solo en el navegador donde se facturó.
async function markAlreadyInvoicedButtons(orderIds) {
  const ids = (orderIds || []).filter(Boolean).map(String);
  if (ids.length === 0 || !supabase) return;

  const { data, error } = await supabase
    .from("invoices")
    .select("order_id")
    .in("order_id", ids);

  if (error || !data) return;

  data.forEach((row) => {
    const btn = document.querySelector(`[data-facturar-id="${row.order_id}"]`);
    if (btn) setBtnFacturarState(btn, "success");
  });
}

async function generarYDescargarFacturaPDF(payload) {
  const session = await supabase.auth.getSession();
  const token = session?.data?.session?.access_token || "";

  const resp = await fetch(`${INVOICE_BACKEND_URL}/api/invoices/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    let message = errText || `HTTP ${resp.status}`;
    try {
      const parsed = JSON.parse(errText);
      if (parsed?.error) message = parsed.error;
    } catch {
      // mantener errText crudo
    }
    throw new Error(message);
  }

  const blob = await resp.blob();
  const disposition = resp.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match ? match[1] : `Factura_${payload.orderNumber}.pdf`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  // El respaldo en Drive es best-effort: si falló, avisamos pero la
  // descarga local ya se hizo igual, no es un error de la facturación.
  if (resp.headers.get("X-Drive-Upload") === "failed") {
    alert("La factura se descargó bien, pero no se pudo subir el respaldo a Google Drive. Revisá la conexión o los permisos y probá de nuevo más tarde (no hace falta refacturar).");
  }
}

async function handleFacturarClick(orderId) {
  const order = currentOrdersList.find((o) => String(o.id) === String(orderId));
  if (!order) {
    alert("Pedido no encontrado en la lista activa.");
    return;
  }

  const btn = document.querySelector(`[data-facturar-id="${orderId}"]`);
  setBtnFacturarState(btn, "loading");

  const docStr = order.dni || "";

  try {
    const { data: orderData, error: itemsError } = await supabase
      .from("orders")
      .select("order_items(id, product_name, quantity, price_snapshot, status)")
      .eq("id", orderId)
      .single();

    if (itemsError) {
      throw new Error(`No se pudieron cargar los items: ${itemsError.message}`);
    }

    const activeItems = getActiveOrderItems(orderData).map((i) => ({
        productName: i.product_name,
        quantity: Number(i.quantity),
        priceSnapshot: Number(i.price_snapshot),
        subtotalBase: Number(i.quantity) * Number(i.price_snapshot),
      }));

    // Si no hay items activos, igual llamamos al backend: puede ser reimpresión
    // de una factura ya emitida (usa invoice_items congelados).

    const payload = {
      orderId: order.id,
      orderNumber: order.order_number,
      customerName: order.customer_name || "",
      cuit: docStr,
      tipoFactura: detectarTipoFactura(docStr, order.invoice_always_a),
      address: order.address || "",
      locality: order.city || "",
      province: order.province || "",
      totalAmount: order.total_amount,
      montoFacturar: calcularMontoFacturar(order.total_amount, order.invoice_full_amount),
      orderItems: activeItems,
    };

    await generarYDescargarFacturaPDF(payload);
    setBtnFacturarState(btn, "success");
  } catch (err) {
    setBtnFacturarState(btn, "error");
    alert(`Error al facturar: ${err.message}`);
  }
}

function getShippingListChecksStorageKey(transportId, date) {
  if (!transportId || !date) return null;
  return `${SHIPPING_LIST_CHECKS_STORAGE_PREFIX}:${transportId}:${date}`;
}

function loadShippingListChecks(transportId, date) {
  const key = getShippingListChecksStorageKey(transportId, date);
  if (!key) return {};
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveShippingListCheck(transportId, date, orderId, checked) {
  const key = getShippingListChecksStorageKey(transportId, date);
  if (!key || !orderId) return;
  const state = loadShippingListChecks(transportId, date);
  if (checked) state[orderId] = true;
  else delete state[orderId];
  localStorage.setItem(key, JSON.stringify(state));
}

function getShippingListPrimaryName(order) {
  return String(
    order?.primary_customer_name ||
    order?.customer_primary_name ||
    order?.customer_name ||
    ""
  ).trim();
}

function shippingListOrderUsesSubName(order) {
  const primary = String(order?.primary_customer_name || order?.customer_primary_name || "").trim();
  const shown = String(order?.customer_name || "").trim();
  if (!primary || !shown) return false;
  return normalizeLabelNameCompare(primary) !== normalizeLabelNameCompare(shown);
}

async function enrichShippingListOrdersPrimaryNames(orders) {
  if (!Array.isArray(orders) || orders.length === 0) return orders;

  const needsEnrich = orders.some((order) => !String(order?.primary_customer_name || "").trim());
  if (!needsEnrich) return orders;

  if (!supabase) supabase = await getSupabase();
  if (!supabase) return orders;

  const orderIds = orders.map((o) => o.id).filter(Boolean);
  if (orderIds.length === 0) return orders;

  const primaryByOrderId = new Map();
  const BATCH = 100;
  for (let i = 0; i < orderIds.length; i += BATCH) {
    const batch = orderIds.slice(i, i + BATCH);
    const { data, error } = await supabase
      .from("orders")
      .select("id, customers(full_name)")
      .in("id", batch);

    if (error) {
      console.warn("⚠️ No se pudo cargar titular de clientes para la lista:", error.message || error);
      break;
    }

    (data || []).forEach((row) => {
      const customer = Array.isArray(row.customers) ? row.customers[0] : row.customers;
      const fullName = String(customer?.full_name || "").trim();
      if (row.id && fullName) primaryByOrderId.set(row.id, fullName);
    });
  }

  return orders.map((order) => {
    if (String(order?.primary_customer_name || "").trim()) return order;
    const primary = primaryByOrderId.get(order.id);
    if (!primary) return order;
    return { ...order, primary_customer_name: primary };
  });
}

function setupShippingListCheckHandlers(transportId, date) {
  const content = document.getElementById("orders-list-content");
  if (!content) return;

  content.onchange = (e) => {
    const checkbox = e.target.closest(".shipping-list-check");
    if (!checkbox) return;
    saveShippingListCheck(transportId, date, checkbox.dataset.orderId, checkbox.checked);
  };
}

function isFormosaShippingOrder(order) {
  const province = String(order.province || "").trim().toLowerCase();
  const city = String(order.city || "").trim().toLowerCase();
  return province === "formosa" || city === "formosa";
}

/** Formosa primero; dentro de Formosa, el último finalizado arriba (RPC devuelve sent_at ASC). */
function sortShippingListOrders(orders) {
  if (!Array.isArray(orders) || orders.length <= 1) return orders || [];
  const formosa = [];
  const others = [];
  for (const order of orders) {
    if (isFormosaShippingOrder(order)) formosa.push(order);
    else others.push(order);
  }
  formosa.reverse();
  return [...formosa, ...others];
}

/**
 * Recalcula order.total_amount para pedidos de la lista de envíos (rpc_get_shipping_orders),
 * aplicando envío/descuento/extras guardados en notes y el descuento de ofertas/promos
 * 2x1/2xMonto — igual criterio que el ticket y el rótulo de cada pedido individual.
 *
 * rpc_get_shipping_orders devuelve o.total_amount tal cual está en la base, que puede no
 * tener el descuento de promociones aplicado en pedidos históricos (bug corregido 2026-07-23
 * en order-creator.js/rpc_checkout_cart). Se recalcula acá en el cliente para no depender de
 * un cambio de RPC en producción.
 *
 * @param {Array<{id: string, total_amount: number}>} list
 * @returns {Promise<Array>} misma lista, con total_amount corregido
 */
// referenceDate: fecha filtrada de la lista de envíos ('YYYY-MM-DD'), NO la de hoy.
// Todos los pedidos de este batch fueron enviados ese día (filtro de rpc_get_shipping_orders),
// así que las promociones a aplicar son las que estaban activas ESE día, no las de hoy — evitar
// que al reimprimir una lista vieja se le apliquen promos actuales que no existían en ese momento
// (o se le quiten promos que sí estaban vigentes entonces y ya vencieron). Fix 2026-07-23.
/** Listas guardadas: snapshot `orders_data` + totales en vivo (envío/descuento/promo/extras). */
async function loadSavedListOrdersWithLiveTotals(list) {
  return enrichShippingListOrdersWithCorrectedTotal(list?.orders_data || [], list?.list_date);
}

async function enrichShippingListOrdersWithCorrectedTotal(list, referenceDate) {
  if (!supabase || !Array.isArray(list) || list.length === 0) return list;
  const orderIds = list.map((o) => o.id).filter(Boolean);
  if (orderIds.length === 0) return list;

  const [{ data: itemsData, error: itemsError }, { data: notesData, error: notesError }] = await Promise.all([
    supabase.from("order_items").select("id, order_id, variant_id, quantity, price_snapshot, status, created_at").in("order_id", orderIds),
    supabase.from("orders").select("id, notes, correo_shipping_cost, shipping_amount").in("id", orderIds),
  ]);

  if (itemsError || notesError) {
    console.warn("⚠️ No se pudo recalcular el total de la lista de envíos con promos:", itemsError || notesError);
    return list;
  }

  const itemsByOrder = new Map();
  for (const item of itemsData || []) {
    if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
    itemsByOrder.get(item.order_id).push(item);
  }
  const extrasByOrder = new Map((notesData || []).map((o) => [o.id, o]));

  return Promise.all(
    list.map(async (order) => {
      const orderItems = getActiveOrderItems(itemsByOrder.get(order.id) || []);
      const offersData = await getOffersAndPromotionsForOrder({ order_items: orderItems }, referenceDate);
      const productsSubtotal = orderItems.reduce(
        (sum, item) => sum + (item.quantity || 0) * getClosedOrderUnitPrice(item),
        0
      );

      const extrasRow = extrasByOrder.get(order.id) || {};
      const {
        shippingAmount,
        discountAmount,
        extrasAmount,
        extrasPercentage,
      } = parseClosedOrderPricingExtras({
        notes: extrasRow.notes ?? order.notes,
        correo_shipping_cost: extrasRow.correo_shipping_cost ?? order.correo_shipping_cost,
        shipping_amount: extrasRow.shipping_amount ?? order.shipping_amount,
      });

      const extrasPercentAmount = extrasPercentage > 0 ? (productsSubtotal * extrasPercentage / 100) : 0;
      const correctedTotal = floorOrderTotalAr(
        productsSubtotal + shippingAmount - discountAmount + extrasAmount + extrasPercentAmount - offersData.totalDiscount
      );

      return { ...order, total_amount: correctedTotal };
    })
  );
}

// Función para cargar pedidos para la lista de impresión.
// Usa RPC rpc_get_shipping_orders para evitar el límite de filas de PostgREST y alinear con el criterio del día.
async function loadOrdersForList(transportId, date) {
  try {
    if (!transportId || !date) {
      console.warn("⚠️ Transporte y fecha son requeridos");
      return [];
    }

    console.log("🔍 Buscando pedidos para lista de envíos:", { transportId, date });

    const { data: orders, error } = await supabase.rpc("rpc_get_shipping_orders", {
      p_date: date,
      p_transport_id: transportId
    });

    if (error) {
      console.error("❌ Error cargando pedidos (RPC):", error);
      throw error;
    }

    const list = Array.isArray(orders) ? orders : [];
    console.log(`✅ Pedidos devueltos por rpc_get_shipping_orders: ${list.length}`);

    const withCorrectedTotals = await enrichShippingListOrdersWithCorrectedTotal(list, date);
    const enriched = await enrichShippingListOrdersPrimaryNames(withCorrectedTotals);
    return sortShippingListOrders(enriched);
  } catch (error) {
    console.error("❌ Error en loadOrdersForList:", error);
    throw error;
  }
}

// Función para cargar pedidos para extracción Excel
// Usa RPC rpc_get_shipping_orders_range para evitar límite de filas y alinear con el mismo criterio que la lista de envíos.
async function loadOrdersForExtract(startDate, endDate, transportId = null) {
  try {
    if (!startDate || !endDate) {
      console.warn("⚠️ Fechas desde y hasta son requeridas");
      return [];
    }

    const pTransportId = (transportId && transportId !== "" && transportId !== "all") ? transportId : null;
    console.log("🔍 Buscando pedidos para extracción (RPC):", { startDate, endDate, transportId: pTransportId });

    const { data: orders, error } = await supabase.rpc("rpc_get_shipping_orders_range", {
      p_start_date: startDate,
      p_end_date: endDate,
      p_transport_id: pTransportId
    });

    if (error) {
      console.error("❌ Error cargando pedidos para extracción (RPC):", error);
      throw error;
    }

    const list = Array.isArray(orders) ? orders : [];
    console.log(`✅ Pedidos devueltos por rpc_get_shipping_orders_range: ${list.length}`);

    return list;
  } catch (error) {
    console.error("❌ Error en loadOrdersForExtract:", error);
    throw error;
  }
}

/** Monto para celda Excel: entero si no hay centavos (evita 207000.00); número con decimales si hace falta. */
function amountForExcelExport(value) {
  const raw = parseARSNumber(value || 0);
  if (!Number.isFinite(raw)) return 0;
  const rounded2 = Math.round(raw * 100) / 100;
  return Math.abs(rounded2 - Math.round(rounded2)) < 1e-6 ? Math.round(rounded2) : rounded2;
}

// Función para descargar Excel con los datos extraídos
function downloadExtractExcel(orders, startDate, endDate) {
  try {
    if (!window.XLSX) {
      alert("Error: Librería SheetJS no está disponible. Por favor, recarga la página.");
      return;
    }

    if (!orders || orders.length === 0) {
      alert("No hay pedidos para exportar.");
      return;
    }

    // Preparar datos para Excel
    const excelData = orders.map(order => {
      // Formatear fecha de envío (dd/mm/aaaa)
      let fechaEnvio = "";
      if (order.sent_at) {
        const date = new Date(order.sent_at);
        const day = String(date.getDate()).padStart(2, '0');
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const year = date.getFullYear();
        fechaEnvio = `${day}/${month}/${year}`;
      }

      const monto = amountForExcelExport(order.total_amount);
      const pagoLabel = order.status === "devolución"
        ? "Devolución"
        : (order.payment_method || "Sin especificar");

      return {
        "Fecha de envío": fechaEnvio,
        "Nombre del cliente del envío": order.customer_name || "Sin nombre",
        "Pagos": pagoLabel,
        "Monto de este pedido": monto,
        "Transporte que fue enviado": order.transport_name || "Sin transporte asignado"
      };
    });

    // Crear workbook y worksheet
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(excelData);

    // Ajustar ancho de columnas
    const colWidths = [
      { wch: 15 }, // Fecha de envío
      { wch: 40 }, // Nombre del cliente
      { wch: 20 }, // Pagos
      { wch: 20 }, // Monto
      { wch: 30 }  // Transporte
    ];
    ws['!cols'] = colWidths;

    // Agregar worksheet al workbook
    XLSX.utils.book_append_sheet(wb, ws, "Envíos");

    // Generar nombre de archivo
    const startDateStr = startDate.replace(/-/g, "");
    const endDateStr = endDate.replace(/-/g, "");
    const filename = `Extraccion_Envios_${startDateStr}_${endDateStr}.xlsx`;

    // Descargar archivo
    XLSX.writeFile(wb, filename);

    console.log(`✅ Archivo Excel descargado: ${filename}`);
  } catch (error) {
    console.error("❌ Error generando Excel:", error);
    alert("Error al generar el archivo Excel: " + (error.message || "Error desconocido"));
  }
}

// Función para renderizar la lista de pedidos
function renderOrdersList(orders, transportName, date, transportId = null) {
  const container = document.getElementById("orders-list-container");
  const content = document.getElementById("orders-list-content");
  const empty = document.getElementById("orders-list-empty");
  const title = document.getElementById("orders-list-title");
  const printBtn = document.getElementById("print-pdf-btn");
  const resolvedTransportId = transportId || currentFilterTransportId || "";

  if (!orders || orders.length === 0) {
    container.style.display = "none";
    empty.style.display = "block";
    printBtn.style.display = "none";
    return;
  }

  container.style.display = "block";
  empty.style.display = "none";
  printBtn.style.display = "inline-block";

  // Formatear fecha para mostrar (usar la fecha del parámetro directamente, no convertir)
  const dateParts = date.split('-');
  const year = parseInt(dateParts[0]);
  const month = parseInt(dateParts[1]) - 1; // Mes es 0-indexed
  const day = parseInt(dateParts[2]);
  const dateObj = new Date(year, month, day);
  const formattedDate = dateObj.toLocaleDateString("es-AR", {
    year: "numeric",
    month: "long",
    day: "numeric"
  });

  title.textContent = `${orders.length} pedido(s) - ${transportName} - ${formattedDate}`;

  const checkedState = loadShippingListChecks(resolvedTransportId, date);

  // Crear tabla
  let tableHTML = `
    <table class="orders-list-table">
      <thead>
        <tr>
          <th class="col-check" title="Control interno">✓</th>
          <th class="col-primary-name">Titular</th>
          <th>Cliente</th>
          <th>DNI</th>
          <th>Dirección</th>
          <th>Localidad</th>
          <th>Teléfono</th>
          <th>Productos</th>
          <th>Paquetes</th>
          <th>Total</th>
          <th>Factura</th>
        </tr>
      </thead>
      <tbody>
  `;

  orders.forEach(order => {
    const locality = [order.city, order.province].filter(Boolean).join(", ") || "Sin localidad";
    const totalFormatted = new Intl.NumberFormat("es-AR", {
      style: "currency",
      currency: "ARS",
      minimumFractionDigits: 0
    }).format(order.total_amount);
    const orderId = order.id || "";
    const isChecked = !!(orderId && checkedState[orderId]);
    const primaryName = getShippingListPrimaryName(order);
    const usesSubName = shippingListOrderUsesSubName(order);
    const primaryCell = primaryName
      ? `<span class="primary-name-label${usesSubName ? "" : " is-same-as-client"}">${escapeHtml(primaryName)}</span>`
      : "";

    tableHTML += `
      <tr data-order-id="${escapeHtml(orderId)}">
        <td class="col-check">
          <input
            type="checkbox"
            class="shipping-list-check"
            data-order-id="${escapeHtml(orderId)}"
            ${isChecked ? "checked" : ""}
            aria-label="Marcar pedido ${escapeHtml(order.order_number || orderId.substring(0, 8))}"
          />
        </td>
        <td class="col-primary-name">${primaryCell}</td>
        <td>${escapeHtml(order.customer_name)}</td>
        <td>${escapeHtml(formatDniDisplay(order.dni) || "-")}</td>
        <td>${escapeHtml(order.address)}</td>
        <td>${escapeHtml(locality)}</td>
        <td>${escapeHtml(order.phone)}</td>
        <td>${order.items_count}</td>
        <td>${order.packages_count}</td>
        <td>${totalFormatted}</td>
        <td>
          <button
            class="btn-facturar"
            data-facturar-id="${escapeHtml(orderId)}"
            title="Generar factura (${order.invoice_full_amount ? "100%" : "30%"})">
            Facturar
          </button>
        </td>
      </tr>
    `;
  });

  tableHTML += `
      </tbody>
    </table>
  `;

  content.innerHTML = tableHTML;
  setupShippingListCheckHandlers(resolvedTransportId, date);
  markAlreadyInvoicedButtons(orders.map((o) => o.id));
}

// Función para generar PDF (y guardar la lista)
async function generateShippingListPDF(orders, transportName, date, transportId = null) {
  if (!window.jspdf) {
    alert("Error: Librería jsPDF no está disponible. Por favor, recarga la página.");
    return;
  }

  const { jsPDF } = window.jspdf;

  // Crear documento A4 en orientación horizontal (297mm x 210mm)
  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "a4"
  });

  // Función para agregar una página del PDF
  function addPageToPDF() {
    // Encabezado - título a la izquierda, transporte y fecha a la derecha
    doc.setFontSize(18);
    doc.setFont(undefined, "bold");
    doc.text("Lista de Envíos FYL", 15, 20);

    doc.setFontSize(11);
    doc.setFont(undefined, "normal");
    
    // Transporte y fecha alineados a la derecha
    doc.text(`Transporte: ${transportName}`, 282, 15, { align: "right" });

    // Convertir fecha correctamente usando fecha local (evitar problemas de UTC)
    const dateParts = date.split('-');
    const year = parseInt(dateParts[0]);
    const month = parseInt(dateParts[1]) - 1; // Mes es 0-indexed
    const day = parseInt(dateParts[2]);
    const dateObj = new Date(year, month, day);
    const formattedDate = dateObj.toLocaleDateString("es-AR", {
      year: "numeric",
      month: "long",
      day: "numeric"
    });
    doc.text(`Fecha: ${formattedDate}`, 282, 22, { align: "right" });

    // Tabla de pedidos - comenzar más arriba para aprovechar el espacio
    const tableData = orders.map((order, index) => {
      const locality = [order.city, order.province].filter(Boolean).join(", ") || "Sin localidad";
      const totalFormatted = new Intl.NumberFormat("es-AR", {
        style: "currency",
        currency: "ARS",
        minimumFractionDigits: 0
      }).format(order.total_amount);

      return [
        (index + 1).toString(),
        order.customer_name,
        order.address,
        locality,
        order.phone,
        order.items_count.toString(),
        order.packages_count.toString(),
        order.payment_method || "Sin especificar",
        totalFormatted
      ];
    });

    // Calcular totales
    const totalProductos = orders.reduce((sum, order) => sum + (order.items_count || 0), 0);
    const totalPaquetes = orders.reduce((sum, order) => sum + (order.packages_count || 1), 0);
    const totalMonto = orders.reduce((sum, order) => sum + parseARSNumber(order.total_amount || 0), 0);
    // Formatear total sin espacios para evitar división en dos líneas
    const totalMontoFormatted = new Intl.NumberFormat("es-AR", {
      style: "currency",
      currency: "ARS",
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(totalMonto).replace(/\s/g, ""); // Eliminar espacios que puedan causar división

    doc.autoTable({
      startY: 30,
      head: [["N°", "Cliente", "Dirección", "Localidad", "Teléfono", "Productos", "Paquetes", "Método Pago", "Total"]],
      body: tableData,
      styles: { fontSize: 9 },
      headStyles: { fillColor: [23, 162, 184], textColor: 255, fontStyle: "bold" },
      alternateRowStyles: { fillColor: [245, 245, 245] },
      margin: { left: 15, right: 15 },
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' }, // N°
        1: { cellWidth: 38 }, // Cliente
        2: { cellWidth: 60 }, // Dirección
        3: { cellWidth: 38 }, // Localidad
        4: { cellWidth: 26 }, // Teléfono
        5: { cellWidth: 18 }, // Productos
        6: { cellWidth: 18 }, // Paquetes
        7: { cellWidth: 26 }, // Método Pago
        8: { cellWidth: 30, halign: 'right' } // Total - alineado a la derecha
      }
    });

    // Total de paquetes y firma en la misma altura
    const finalY = doc.lastAutoTable.finalY + 15;
    
    // Total de paquetes a la izquierda
    doc.setFontSize(12);
    doc.setFont(undefined, "bold");
    doc.text(`Total de Paquetes: ${totalPaquetes}`, 20, finalY);

    // Firma a la derecha a la misma altura
    doc.setFontSize(10);
    doc.setFont(undefined, "normal");
    doc.text("Firma del Transporte:", 130, finalY);
    doc.line(130, finalY + 5, 180, finalY + 5);
    doc.text("Aclaración:", 190, finalY);
    doc.line(190, finalY + 5, 240, finalY + 5);
  }

  // Agregar primera página (original)
  addPageToPDF();

  // Agregar segunda página (duplicado)
  doc.addPage();
  addPageToPDF();

  // Generar nombre de archivo
  const dateStr = date.replace(/-/g, "");
  const transportStr = transportName.replace(/[^a-zA-Z0-9]/g, "_");
  const filename = `Lista_Envio_${transportStr}_${dateStr}.pdf`;

  // Guardar la lista en la base de datos
  try {
    if (transportId && orders.length > 0) {
      const { data, error } = await supabase.rpc("rpc_save_shipping_list", {
        p_transport_id: transportId,
        p_transport_name: transportName,
        p_list_date: date,
        p_orders_data: orders
      });

      if (error) {
        console.error("❌ Error guardando lista:", error);
        // Continuar con la descarga aunque falle el guardado
      } else {
        console.log("✅ Lista guardada correctamente:", data);
      }
    }
  } catch (error) {
    console.error("❌ Error al guardar lista:", error);
    // Continuar con la descarga aunque falle el guardado
  }

  // Descargar PDF
  doc.save(filename);
}

// Función para cargar listas guardadas
async function loadSavedShippingLists(startDate = null, endDate = null) {
  try {
    const { data, error } = await supabase.rpc("rpc_get_shipping_lists", {
      p_start_date: startDate,
      p_end_date: endDate
    });

    if (error) {
      console.error("❌ Error cargando listas guardadas:", error);
      throw error;
    }

    return data || [];
  } catch (error) {
    console.error("❌ Error en loadSavedShippingLists:", error);
    throw error;
  }
}

// Función para renderizar listas guardadas
function renderSavedShippingLists(lists) {
  const container = document.getElementById("saved-lists-content");

  if (!lists || lists.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 48px; color: #666;">
        <p>No se encontraron listas guardadas para el rango de fechas seleccionado.</p>
      </div>
    `;
    return;
  }

  let html = "";
  lists.forEach(list => {
    const dateObj = new Date(list.list_date);
    const formattedDate = dateObj.toLocaleDateString("es-AR", {
      year: "numeric",
      month: "long",
      day: "numeric"
    });
    const createdDate = new Date(list.created_at);
    const formattedCreated = createdDate.toLocaleDateString("es-AR", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });

    html += `
      <div class="saved-list-item" data-list-id="${list.id}">
        <div class="saved-list-info">
          <h4>${escapeHtml(list.transport_name)}</h4>
          <p><strong>Fecha de envío:</strong> ${formattedDate}</p>
          <p><strong>Pedidos:</strong> ${list.orders_count}</p>
          <p><strong>Guardada el:</strong> ${formattedCreated}</p>
        </div>
        <div class="saved-list-actions">
          <button class="btn btn-primary view-list-btn" data-list-id="${list.id}">👁️ Ver</button>
          <button class="btn btn-success print-list-btn" data-list-id="${list.id}">🖨️ Imprimir</button>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

// Función para cargar y mostrar una lista guardada
async function loadSavedList(listId) {
  try {
    const { data, error } = await supabase
      .from("shipping_lists")
      .select("*")
      .eq("id", listId)
      .single();

    if (error) {
      throw error;
    }

    return data;
  } catch (error) {
    console.error("❌ Error cargando lista guardada:", error);
    throw error;
  }
}

// Función helper para escapar HTML
function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

// Configurar eventos para el modal de Imprimir Listas
function setupPrintListsModal() {
  const printListsBtn = document.getElementById("print-lists-btn");
  const printListsModal = document.getElementById("print-lists-modal");
  const closePrintListsModal = document.getElementById("close-print-lists-modal");
  const searchOrdersBtn = document.getElementById("search-orders-btn");
  const printPdfBtn = document.getElementById("print-pdf-btn");
  const filterTransport = document.getElementById("filter-transport");
  const filterDate = document.getElementById("filter-date");

  // Establecer fecha por defecto (hoy) usando hora de Buenos Aires
  if (filterDate) {
    const todayBA = new Date().toLocaleDateString("en-CA", {
      timeZone: "America/Argentina/Buenos_Aires",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    filterDate.value = todayBA;
  }

  // Abrir modal
  if (printListsBtn) {
    printListsBtn.addEventListener("click", async () => {
      if (printListsModal) {
        printListsModal.classList.add("active");

        // Fecha por defecto = hoy en Buenos Aires (refrescar cada vez que se abre para que coincida con el día al buscar)
        if (filterDate) {
          filterDate.value = new Date().toLocaleDateString("en-CA", {
            timeZone: "America/Argentina/Buenos_Aires",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          });
        }

        populateExtractTransportSelect();
      }
    });
  }

  // Cerrar modal
  if (closePrintListsModal) {
    closePrintListsModal.addEventListener("click", () => {
      if (printListsModal) {
        printListsModal.classList.remove("active");
      }
    });
  }

  // Cerrar modal al hacer clic fuera
  if (printListsModal) {
    printListsModal.addEventListener("click", (e) => {
      if (e.target === printListsModal) {
        printListsModal.classList.remove("active");
      }
    });
  }

  // Buscar pedidos
  if (searchOrdersBtn) {
    searchOrdersBtn.addEventListener("click", async () => {
      const transportId = filterTransport?.value;
      const date = filterDate?.value;

      if (!transportId) {
        alert("Por favor, selecciona un transporte.");
        return;
      }

      if (!date) {
        alert("Por favor, selecciona una fecha.");
        return;
      }

      try {
        searchOrdersBtn.disabled = true;
        searchOrdersBtn.textContent = "Buscando...";

        const orders = await loadOrdersForList(transportId, date);
        currentOrdersList = orders;

        const selectedTransport = scheduledTransports.find(t => t.id === transportId);
        currentTransportName = selectedTransport?.name || "Desconocido";
        currentFilterDate = date;
        currentFilterTransportId = transportId;

        renderOrdersList(orders, currentTransportName, date, transportId);
      } catch (error) {
        console.error("❌ Error buscando pedidos:", error);
        alert("Error al buscar pedidos: " + (error.message || "Error desconocido"));
      } finally {
        searchOrdersBtn.disabled = false;
        searchOrdersBtn.textContent = "🔍 Buscar";
      }
    });
  }

  // Imprimir PDF - remover listeners anteriores para evitar duplicados
  if (printPdfBtn) {
    // Clonar el botón para remover todos los listeners anteriores
    const newPrintPdfBtn = printPdfBtn.cloneNode(true);
    printPdfBtn.parentNode.replaceChild(newPrintPdfBtn, printPdfBtn);

    newPrintPdfBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();

      if (currentOrdersList.length === 0) {
        alert("No hay pedidos para imprimir.");
        return;
      }

      const transportId = filterTransport?.value;
      await generateShippingListPDF(currentOrdersList, currentTransportName, currentFilterDate, transportId);
    });
  }

  const ordersListContent = document.getElementById("orders-list-content");
  if (ordersListContent && !ordersListContent.dataset.facturarBound) {
    ordersListContent.dataset.facturarBound = "1";
    ordersListContent.addEventListener("click", (e) => {
      const btn = e.target.closest(".btn-facturar");
      if (btn) handleFacturarClick(btn.dataset.facturarId);
    });
  }

  // Tabs
  const tabButtons = document.querySelectorAll(".tab-btn");
  const tabContents = document.querySelectorAll(".tab-content");

  tabButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      const targetTab = btn.dataset.tab;

      // Actualizar botones
      tabButtons.forEach(b => b.classList.remove("active"));
      btn.classList.add("active");

      // Actualizar contenidos
      tabContents.forEach(content => {
        content.classList.remove("active");
        content.style.display = "none";
      });

      const targetContent = document.getElementById(`tab-${targetTab}`);
      if (targetContent) {
        targetContent.classList.add("active");
        targetContent.style.display = "block";
      }
    });
  });

  // Búsqueda de listas guardadas
  const searchSavedListsBtn = document.getElementById("search-saved-lists-btn");
  const savedListsStartDate = document.getElementById("saved-lists-start-date");
  const savedListsEndDate = document.getElementById("saved-lists-end-date");

  if (searchSavedListsBtn) {
    searchSavedListsBtn.addEventListener("click", async () => {
      try {
        searchSavedListsBtn.disabled = true;
        searchSavedListsBtn.textContent = "Buscando...";

        const startDate = savedListsStartDate?.value || null;
        const endDate = savedListsEndDate?.value || null;

        const lists = await loadSavedShippingLists(startDate, endDate);
        renderSavedShippingLists(lists);
      } catch (error) {
        console.error("❌ Error buscando listas guardadas:", error);
        alert("Error al buscar listas guardadas: " + (error.message || "Error desconocido"));
      } finally {
        searchSavedListsBtn.disabled = false;
        searchSavedListsBtn.textContent = "🔍 Buscar Listas";
      }
    });
  }

  // Descarga de Excel para Extraer
  const downloadExcelBtn = document.getElementById("download-excel-btn");
  const extractStartDate = document.getElementById("extract-start-date");
  const extractEndDate = document.getElementById("extract-end-date");
  const extractTransport = document.getElementById("extract-transport");
  const extractMessage = document.getElementById("extract-message");

  if (downloadExcelBtn) {
    downloadExcelBtn.addEventListener("click", async () => {
      const startDate = extractStartDate?.value;
      const endDate = extractEndDate?.value;
      const transportId = extractTransport?.value || null;

      if (!startDate || !endDate) {
        alert("Por favor, selecciona las fechas desde y hasta.");
        return;
      }

      // Validar que la fecha desde sea menor o igual a la fecha hasta
      if (new Date(startDate) > new Date(endDate)) {
        alert("La fecha 'Desde' debe ser menor o igual a la fecha 'Hasta'.");
        return;
      }

      try {
        downloadExcelBtn.disabled = true;
        downloadExcelBtn.textContent = "Generando Excel...";
        
        if (extractMessage) {
          extractMessage.style.display = "block";
          extractMessage.innerHTML = "<p>Buscando pedidos...</p>";
        }

        const orders = await loadOrdersForExtract(startDate, endDate, transportId);

        if (extractMessage) {
          if (orders.length === 0) {
            extractMessage.innerHTML = "<p style='color: #dc3545;'>No se encontraron pedidos para los filtros seleccionados.</p>";
            downloadExcelBtn.disabled = false;
            downloadExcelBtn.textContent = "📥 Descargar Excel";
            return;
          } else {
            extractMessage.innerHTML = `<p style='color: #28a745;'>Se encontraron ${orders.length} pedidos. Generando archivo Excel...</p>`;
          }
        }

        downloadExtractExcel(orders, startDate, endDate);

        if (extractMessage) {
          extractMessage.innerHTML = `<p style='color: #28a745;'>✅ Archivo Excel generado correctamente con ${orders.length} pedidos.</p>`;
        }
      } catch (error) {
        console.error("❌ Error generando Excel:", error);
        alert("Error al generar el archivo Excel: " + (error.message || "Error desconocido"));
        if (extractMessage) {
          extractMessage.innerHTML = "<p style='color: #dc3545;'>Error al generar el archivo Excel.</p>";
        }
      } finally {
        downloadExcelBtn.disabled = false;
        downloadExcelBtn.textContent = "📥 Descargar Excel";
      }
    });
  }

  // Ver lista guardada
  document.addEventListener("click", async (e) => {
    if (e.target.classList.contains("view-list-btn")) {
      const listId = e.target.dataset.listId;
      try {
        const list = await loadSavedList(listId);
        // Recalcular totales en vivo: el snapshot queda viejo si se editó un enviado después.
        const withCorrectedTotals = await loadSavedListOrdersWithLiveTotals(list);
        const orders = await enrichShippingListOrdersPrimaryNames(withCorrectedTotals);

        // Cambiar a tab de nueva lista y mostrar los datos
        document.querySelector('[data-tab="new-list"]').click();
        currentFilterTransportId = list.transport_id || "";
        currentFilterDate = list.list_date || "";
        currentOrdersList = orders;
        currentTransportName = list.transport_name || "";
        renderOrdersList(orders, list.transport_name, list.list_date, list.transport_id);

        // Mostrar el contenedor
        const container = document.getElementById("orders-list-container");
        if (container) {
          container.style.display = "block";
        }

        // Ocultar botón de imprimir (ya está guardada)
        if (printPdfBtn) {
          printPdfBtn.style.display = "none";
        }
      } catch (error) {
        console.error("❌ Error cargando lista:", error);
        alert("Error al cargar la lista: " + (error.message || "Error desconocido"));
      }
    }

    // Imprimir lista guardada
    if (e.target.classList.contains("print-list-btn")) {
      const listId = e.target.dataset.listId;
      try {
        const list = await loadSavedList(listId);
        const orders = await loadSavedListOrdersWithLiveTotals(list);

        // Generar PDF sin guardar nuevamente (ya está guardada)
        if (!window.jspdf) {
          alert("Error: Librería jsPDF no está disponible.");
          return;
        }

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });

        function addPageToPDF() {
          // Encabezado - título a la izquierda, transporte y fecha a la derecha
          doc.setFontSize(18);
          doc.setFont(undefined, "bold");
          doc.text("Lista de Envíos FYL", 15, 20);

          doc.setFontSize(11);
          doc.setFont(undefined, "normal");
          
          // Transporte y fecha alineados a la derecha
          doc.text(`Transporte: ${list.transport_name}`, 282, 15, { align: "right" });

          // Convertir fecha correctamente usando fecha local (evitar problemas de UTC)
          const listDateParts = list.list_date.split('-');
          const listYear = parseInt(listDateParts[0]);
          const listMonth = parseInt(listDateParts[1]) - 1; // Mes es 0-indexed
          const listDay = parseInt(listDateParts[2]);
          const dateObj = new Date(listYear, listMonth, listDay);
          const formattedDate = dateObj.toLocaleDateString("es-AR", {
            year: "numeric",
            month: "long",
            day: "numeric"
          });
          doc.text(`Fecha: ${formattedDate}`, 282, 22, { align: "right" });

          const tableData = orders.map((order, index) => {
            const locality = [order.city, order.province].filter(Boolean).join(", ") || "Sin localidad";
            const totalFormatted = new Intl.NumberFormat("es-AR", {
              style: "currency",
              currency: "ARS",
              minimumFractionDigits: 0
            }).format(order.total_amount);

            return [
              (index + 1).toString(),
              order.customer_name,
              order.address,
              locality,
              order.phone,
              order.items_count.toString(),
              order.packages_count.toString(),
              totalFormatted
            ];
          });

          // Calcular totales
          const totalProductos = orders.reduce((sum, order) => sum + (order.items_count || 0), 0);
          const totalPaquetes = orders.reduce((sum, order) => sum + (order.packages_count || 1), 0);
          const totalMonto = orders.reduce((sum, order) => sum + parseARSNumber(order.total_amount || 0), 0);
          // Formatear total sin espacios para evitar división en dos líneas
          const totalMontoFormatted = new Intl.NumberFormat("es-AR", {
            style: "currency",
            currency: "ARS",
            minimumFractionDigits: 0,
            maximumFractionDigits: 0
          }).format(totalMonto).replace(/\s/g, ""); // Eliminar espacios que puedan causar división

          doc.autoTable({
            startY: 30,
            head: [["N°", "Cliente", "Dirección", "Localidad", "Teléfono", "Productos", "Paquetes", "Total"]],
            body: tableData,
            styles: { fontSize: 9 },
            headStyles: { fillColor: [23, 162, 184], textColor: 255, fontStyle: "bold" },
            alternateRowStyles: { fillColor: [245, 245, 245] },
            margin: { left: 15, right: 15 },
            columnStyles: {
              0: { cellWidth: 10, halign: 'center' }, // N°
              1: { cellWidth: 42 }, // Cliente
              2: { cellWidth: 70 }, // Dirección
              3: { cellWidth: 42 }, // Localidad
              4: { cellWidth: 28 }, // Teléfono
              5: { cellWidth: 18 }, // Productos
              6: { cellWidth: 18 }, // Paquetes
              7: { cellWidth: 36, halign: 'right' } // Total - alineado a la derecha
            }
          });

          // Total de paquetes y firma en la misma altura
          const finalY = doc.lastAutoTable.finalY + 15;
          
          // Total de paquetes a la izquierda
          doc.setFontSize(12);
          doc.setFont(undefined, "bold");
          doc.text(`Total de Paquetes: ${totalPaquetes}`, 20, finalY);

          // Firma a la derecha a la misma altura
          doc.setFontSize(10);
          doc.setFont(undefined, "normal");
          doc.text("Firma del Transporte:", 130, finalY);
          doc.line(130, finalY + 5, 180, finalY + 5);
          doc.text("Aclaración:", 190, finalY);
          doc.line(190, finalY + 5, 240, finalY + 5);
        }

        addPageToPDF();
        doc.addPage();
        addPageToPDF();

        const dateStr = list.list_date.replace(/-/g, "");
        const transportStr = list.transport_name.replace(/[^a-zA-Z0-9]/g, "_");
        const filename = `Lista_Envio_${transportStr}_${dateStr}.pdf`;

        doc.save(filename);
      } catch (error) {
        console.error("❌ Error imprimiendo lista guardada:", error);
        alert("Error al imprimir la lista: " + (error.message || "Error desconocido"));
      }
    }
  });
}

// Inicializar cuando esté listo
async function initWhenReady() {
  if (document.readyState === "loading") {
    await new Promise(resolve => {
      document.addEventListener("DOMContentLoaded", resolve);
    });
  }

  supabase = await getSupabase();

  if (!supabase) {
    console.error("❌ No se pudo obtener Supabase");
    alert("Error: No se pudo conectar con Supabase. Por favor, recarga la página.");
    return;
  }

  await initClosedOrders();
  // setupPrintListsModal ya se llama en initClosedOrders, no es necesario llamarlo de nuevo
}

initWhenReady();
