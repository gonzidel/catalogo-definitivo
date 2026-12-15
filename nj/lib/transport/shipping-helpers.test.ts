import assert from "node:assert/strict";
import { test } from "node:test";
import { getTransportesDisponibles } from "./index";
import { resolveCloseTransportOptions } from "./shipping-helpers";

function closeOptions(province: string, city: string, current?: string | null) {
  return resolveCloseTransportOptions(
    province,
    city,
    getTransportesDisponibles(province, city),
    current
  );
}

test("Posadas (Misiones) es SEDE y queda primera", () => {
  const { options, recommended } = closeOptions("Misiones", "Posadas");
  assert.deepEqual(options, ["SEDE"]);
  assert.equal(recommended, "SEDE");
});

test("aliases / normalización SEDE (Castelli, El Dorado, Alem sin punto, Juárez largo)", () => {
  for (const [province, city] of [
    ["Chaco", "Castelli"],
    ["Chaco", "CASTELLI"],
    ["Misiones", "El Dorado"],
    ["Misiones", "EL DORADO"],
    ["Misiones", "LEANDRO N ALEM"],
    ["Corrientes", "MARIANO I LOZA"],
    ["Formosa", "Ingeniero Guillermo N. Juarez"],
  ] as const) {
    const { options, recommended } = closeOptions(province, city);
    assert.deepEqual(options, ["SEDE"], `${province}/${city}`);
    assert.equal(recommended, "SEDE", `${province}/${city}`);
  }
});

test("Tacuarendí (Santa Fe) ofrece Snaider además de Correo Argentino", () => {
  for (const city of ["Tacuarendi (Emb. Kilometro 421)", "Tacuarendí"]) {
    const { options, recommended } = closeOptions("Santa Fe", city);
    assert.deepEqual(options, ["Snaider", "Correo Argentino"]);
    assert.equal(recommended, "Snaider");
  }
});

test("el transporte asignado en BD se ofrece y preselecciona aunque la geo no lo liste", () => {
  const { options, recommended } = closeOptions("Tierra del Fuego", "Ushuaia", "Transporte Snaider");
  assert.deepEqual(options, ["Snaider", "Correo Argentino"]);
  assert.equal(recommended, "Snaider");
});

test("sin transporte asignado, se mantienen solo las opciones geo", () => {
  const { options, recommended } = closeOptions("Tierra del Fuego", "Ushuaia");
  assert.deepEqual(options, ["Correo Argentino"]);
  assert.equal(recommended, "Correo Argentino");
});

test("sin provincia o localidad, cae al asignado o a Correo Argentino", () => {
  assert.deepEqual(resolveCloseTransportOptions("", "", [], "Via Cargo"), {
    options: ["Via Cargo"],
    recommended: "Via Cargo",
  });
  assert.deepEqual(resolveCloseTransportOptions("", "", [], null), {
    options: ["Correo Argentino"],
    recommended: "Correo Argentino",
  });
});
