import test from "node:test";
import assert from "node:assert/strict";
import {
  BUSINESS_CASES,
  EXTREME_NEG_DEV_CM,
  FEMALE_SHOE_SEED,
  FEMALE_SHOE_SEED_OPEN,
  FIT_V2,
  PROFILE_META,
  analyzeFit,
  buildCommercialCurve,
  catalogFromFemaleSeed,
  classifyDeviation,
  classifyUsefulMeasure,
  parseSizeToken,
  shiftSizeLabel,
  sizeKey,
} from "../admin/fit-analyzer-engine.js";

test("parseSizeToken distingue simple y doble", () => {
  assert.equal(parseSizeToken("37").midpoint, 37);
  assert.equal(parseSizeToken("37/38").isDouble, true);
  assert.equal(parseSizeToken("37/38").midpoint, 37.5);
  assert.notEqual(sizeKey("37"), sizeKey("37/38"));
});

test("referencia V2.1 cerrado 37 = 24,3 y abierto 37 = 24,7", () => {
  assert.equal(FIT_V2.allowance_closed_cm, 1.0);
  assert.equal(FIT_V2.allowance_open_cm, 1.4);
  const row37 = FEMALE_SHOE_SEED.find((r) => r.size_label === "37");
  assert.equal(row37.measure_cm, 24.3);
  assert.equal(row37.origin, "medido");
  const row36 = FEMALE_SHOE_SEED.find((r) => r.size_label === "36");
  assert.equal(row36.measure_cm, 23.7);
  assert.equal(FEMALE_SHOE_SEED_OPEN.find((r) => r.size_label === "37").measure_cm, 24.7);
  assert.equal(PROFILE_META.D.suggested_shift, 1);
});

test("bandas relativas A/B/C/D (compat) y rangos absolutos V2.1", () => {
  assert.equal(classifyDeviation(-1.05).code, "A");
  assert.equal(classifyDeviation(-1.0).code, "A");
  assert.equal(classifyDeviation(-0.99).code, "B");
  assert.equal(classifyDeviation(-0.35).code, "B");
  assert.equal(classifyDeviation(-0.34).code, "C");
  assert.equal(classifyDeviation(0).code, "C");
  assert.equal(classifyDeviation(0.34).code, "C");
  assert.equal(classifyDeviation(0.35).code, "D");
  assert.equal(classifyUsefulMeasure("37", 24.3, "cerrado").code, "C");
  assert.equal(classifyUsefulMeasure("37", 25.0, "cerrado").code, "D");
  assert.equal(classifyUsefulMeasure("37", 24.7, "abierto").code, "C");
  assert.equal(classifyUsefulMeasure("37", 23.0, "cerrado").code, "A");
  assert.equal(classifyUsefulMeasure("37", 22.0, "cerrado").out_of_range, true);
});

test("casos de negocio V2.1", () => {
  for (const c of BUSINESS_CASES) {
    const shoeType = c.shoe_type || "cerrado";
    const result = analyzeFit(
      {
        familyCode: "femenino",
        shoeType,
        baseType: c.base_type,
        methodCode: "plantilla_interna",
        measurements: [{ size_label: c.size_label, measure_cm: c.measure_cm }],
      },
      catalogFromFemaleSeed({ shoeType })
    );
    assert.equal(result.ok, true, c.id);
    assert.equal(result.apply_correction, false, c.id);
    if (c.expect_manual) {
      assert.equal(result.auto_profile_code, null, c.id);
      assert.ok(result.warnings.includes("base_compartida_manual"), c.id);
      continue;
    }
    assert.ok(c.expect_profile_in.includes(result.auto_profile_code), `${c.id} got ${result.auto_profile_code}`);
    if (c.expect_dev_cm != null) {
      assert.equal(result.rows[0].dev_cm, c.expect_dev_cm, c.id);
    }
    if (c.expect_out_of_range) {
      assert.equal(result.rows[0].row_status, "fuera_de_rango", c.id);
      assert.ok(result.warnings.some((w) => w.startsWith("fuera_de_rango_v2")), c.id);
      assert.equal(result.requires_review, true, c.id);
    }
    if (c.expect_provisional && !c.expect_out_of_range) {
      assert.equal(result.rows[0].row_status, "provisional");
      assert.equal(result.requires_review, true);
    }
    if (c.expect_extreme_review) {
      assert.ok(result.rows[0].dev_cm <= EXTREME_NEG_DEV_CM, c.id);
      assert.ok(result.warnings.some((w) => w.startsWith("desvio_extremo")), c.id);
      assert.equal(result.requires_review, true);
    }
  }
});

test("múltiples mediciones: mayoría de perfiles e inconsistencia", () => {
  const catalog = catalogFromFemaleSeed();
  const ok = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "cerrado",
      baseType: "individual",
      measurements: [
        { size_label: "36", measure_cm: 22.3 },
        { size_label: "37", measure_cm: 23.0 },
      ],
    },
    catalog
  );
  assert.equal(ok.auto_profile_code, "A");
  assert.ok(ok.aggregate_dev_cm != null);

  const bad = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "cerrado",
      baseType: "individual",
      measurements: [
        { size_label: "36", measure_cm: 22.3 },
        { size_label: "37", measure_cm: 24.3 },
      ],
    },
    catalog
  );
  assert.ok(bad.warnings.some((w) => w.startsWith("inconsistencia_medidas")));
  assert.equal(bad.requires_review, true);
});

test("familia sin referencias: mide pero no recomienda", () => {
  const result = analyzeFit(
    {
      familyCode: "masculino",
      shoeType: "cerrado",
      baseType: "individual",
      measurements: [{ size_label: "42", measure_cm: 27.0 }],
    },
    catalogFromFemaleSeed({ shoeRows: [], familyHasEnoughRefs: false })
  );
  assert.equal(result.auto_profile_code, null);
  assert.ok(result.warnings.includes("familia_sin_referencias"));
  assert.equal(result.rows[0].row_status, "sin_referencia");
});

test("método incompatible no compara", () => {
  const result = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "cerrado",
      baseType: "individual",
      methodCode: "largo_horma_fisica",
      measurements: [{ size_label: "37", measure_cm: 24.0 }],
    },
    catalogFromFemaleSeed({ methodCompatible: false, familyHasEnoughRefs: false, shoeRows: [] })
  );
  assert.equal(result.auto_profile_code, null);
  assert.ok(result.warnings.includes("metodo_incompatible"));
  assert.equal(result.apply_correction, false);
});

test("talle doble usa punto medio de referencias", () => {
  const result = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "cerrado",
      baseType: "individual",
      measurements: [{ size_label: "37/38", measure_cm: 24.65 }],
    },
    catalogFromFemaleSeed()
  );
  assert.equal(result.rows[0].is_double, true);
  assert.equal(result.rows[0].ref_cm, 24.65);
  assert.equal(result.rows[0].dev_cm, 0);
  assert.equal(result.auto_profile_code, "C");
});

test("apparel fuera del analizador", () => {
  const result = analyzeFit(
    { familyCode: "apparel", measurements: [{ size_label: "M", measure_cm: 20 }] },
    catalogFromFemaleSeed()
  );
  assert.equal(result.ok, false);
});

test("clasificación: preview de corrección no se aplica sola", () => {
  const result = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "cerrado",
      baseType: "individual",
      measurements: [{ size_label: "36", measure_cm: 22.3 }],
    },
    catalogFromFemaleSeed()
  );
  assert.equal(result.apply_correction, false);
  assert.ok(result.numbering_preview.length >= 1);
  assert.equal(result.auto_profile_code, "A");
  assert.equal(result.auto_suggested_shift, -2);
});

test("shiftSizeLabel desplaza talles simples y dobles", () => {
  assert.equal(shiftSizeLabel("37", -1), "36");
  assert.equal(shiftSizeLabel("37/38", -2), "35/36");
  assert.equal(shiftSizeLabel("37,5", 1), "38.5");
  assert.equal(shiftSizeLabel("M", -1), null);
});

test("curva comercial previsualiza pero exige confirmar corrección", () => {
  const preview = buildCommercialCurve({
    factorySizes: ["37", "37/38"],
    profileCode: "A",
    numberingPolicy: "commercial_corrected",
    suggestedShift: -2,
    confirmCorrection: false,
  });
  assert.deepEqual(
    preview.rows.map((row) => row.commercial_size),
    ["35", "35/36"]
  );
  assert.equal(preview.suggested_shift, -2);
  assert.equal(preview.ready_to_persist, false);

  const confirmed = buildCommercialCurve({
    factorySizes: ["37"],
    profileCode: "A",
    numberingPolicy: "commercial_corrected",
    suggestedShift: -2,
    confirmCorrection: true,
  });
  assert.equal(confirmed.ready_to_persist, true);
});

test("perfil D en FYL V2 sugiere +1; keep_original/shared_base no corrigen", () => {
  const d = buildCommercialCurve({
    factorySizes: ["37"],
    profileCode: "D",
    numberingPolicy: "commercial_corrected",
    suggestedShift: 1,
    confirmCorrection: true,
  });
  assert.equal(d.rows[0].commercial_size, "38");
  assert.equal(d.suggested_shift, 1);

  for (const input of [
    { profileCode: "A", numberingPolicy: "keep_original", suggestedShift: -2 },
    { profileCode: "A", numberingPolicy: "shared_base", suggestedShift: -2 },
    { profileCode: "D", numberingPolicy: "keep_original", suggestedShift: 1 },
  ]) {
    const result = buildCommercialCurve({ factorySizes: ["37/38"], ...input });
    assert.equal(result.rows[0].commercial_size, "37/38");
    assert.equal(result.suggested_shift, 0);
  }
});
