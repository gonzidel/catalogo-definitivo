import assert from "node:assert/strict";
import { test } from "node:test";
import { curateFylOriginals } from "./fyl-originals";
import type { GroupedProduct } from "@/types/catalog";

function product(articulo: string, day: number, hasStock = true): GroupedProduct {
  return {
    Articulo: articulo,
    Descripcion: "",
    Precio: "10000",
    VariantePrincipal: `https://example.com/${articulo}.jpg`,
    FechaPublicacion: `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`,
    Activo: true,
    hasAnyStock: hasStock,
    DetalleColor: [
      { color: "Negro", Precio: "10000", talles: ["37"], images: [`https://example.com/${articulo}.jpg`], hasStock },
    ],
  } as unknown as GroupedProduct;
}

const names = (list: GroupedProduct[]) => list.map((p) => p.Articulo);

test("los más vendidos van primero y el último publicado entra tercero", () => {
  const list = [product("nuevo", 20), product("c", 3), product("a", 1), product("b", 2)];
  assert.deepEqual(names(curateFylOriginals(list, ["A", "b", "c"])), ["a", "b", "nuevo", "c"]);
});

test("si el último publicado ya está arriba no se mueve", () => {
  const list = [product("b", 2), product("a", 20), product("c", 3)];
  assert.deepEqual(names(curateFylOriginals(list, ["a", "b", "c"])), ["a", "b", "c"]);
});

test("los que no están en la lista van de más nuevo a más viejo", () => {
  const list = [product("viejo", 1), product("medio", 5), product("a", 20), product("b", 2)];
  assert.deepEqual(names(curateFylOriginals(list, ["a", "b"])), ["a", "b", "medio", "viejo"]);
});

test("un agotado va al final aunque sea el más vendido", () => {
  const list = [product("a", 20, false), product("b", 2), product("c", 3)];
  assert.deepEqual(names(curateFylOriginals(list, ["a", "b", "c"])), ["b", "c", "a"]);
});

test("sin productos devuelve una lista vacía", () => {
  assert.deepEqual(curateFylOriginals([]), []);
});
