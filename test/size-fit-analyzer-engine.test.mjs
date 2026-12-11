import test from "node:test";
import assert from "node:assert/strict";
import {
  BUSINESS_CASES,
  ENGINE_ID,
  EXTREME_NEG_DEV_CM,
  FEMALE_SHOE_SEED,
  FEMALE_SHOE_SEED_OPEN,
  FIT_V2,
  FOOT_LENGTH_BY_PROFILE,
  NOMINAL_SYSTEMS,
  PROFILE_DEV_BANDS_CM,
  PROFILE_META,
  USEFUL_RANGES_CLOSED,
  USEFUL_RANGES_OPEN,
  analyzeFit,
  buildCommercialCurve,
  buildDimensionalMasterTables,
  catalogFromFemaleSeed,
  classifyDeviation,
  classifyUsefulMeasure,
  formatOriginLabel,
  dimensionalOffset,
  evaluateNominalReference,
  footLengthCm,
  measureToMm,
  parseSizeToken,
  shiftSizeLabel,
  sizeKey,
  usefulRangesFor,
} from "../admin/fit-analyzer-engine.js";

test("parseSizeToken distingue simple y doble", () => {
  assert.equal(parseSizeToken("37").midpoint, 37);
  assert.equal(parseSizeToken("37/38").isDouble, true);
  assert.equal(parseSizeToken("37/38").midpoint, 37.5);
  assert.notEqual(sizeKey("37"), sizeKey("37/38"));
});

test("tablas maestras dimensionales A–D generadas y nombradas", () => {
  const masters = buildDimensionalMasterTables();
  assert.equal(masters.independent_of_ml_size_charts, true);
  assert.equal(masters.keeps_factory_numbering, true);
  assert.equal(masters.tables.length, 4);
  assert.equal(masters.tables[0].table_name, "FYL A · Calce muy reducido");
  assert.equal(masters.tables[1].table_name, "FYL B · Calce reducido / patrón EUR orientativo");
  assert.equal(masters.tables[2].table_name, "FYL C · Referencia habitual FYL");
  assert.equal(masters.tables[3].table_name, "FYL D · Calce amplio / patrón BRA orientativo");
  assert.equal(masters.foot_cm.C[35], 22.0);
  assert.equal(masters.foot_cm.A[37], 22.0);
  assert.equal(masters.equivalence_vs_c.B, -1);
  assert.equal(masters.useful_center_cm.cerrado.C[37], 24.3);
  assert.equal(masters.useful_center_cm.abierto.C[37], 24.7);
  assert.deepEqual(masters.classification_ranges_cm.cerrado[37].C, [24.0, 24.6]);
  assert.equal(PROFILE_DEV_BANDS_CM.A.min_cm, -5 / 3);
  assert.equal(PROFILE_DEV_BANDS_CM.D.max_cm, 1);
  assert.equal(formatOriginLabel("calculado"), "Calculado");
  assert.equal(formatOriginLabel("medido"), "Medido");
});

test("cerca de límite no fuerza REVIEW; fuera de rango sí", () => {
  const near = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "cerrado",
      baseType: "individual",
      measurements: [{ size_label: "37", measure_cm: 24.0 }],
    },
    catalogFromFemaleSeed()
  );
  assert.equal(near.auto_profile_code, "C");
  assert.equal(near.rows[0].near_limit, true);
  assert.equal(near.requires_review, false);

  const review = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "abierto",
      baseType: "individual",
      measurements: [{ size_label: "37", measure_cm: 22.5 }],
    },
    catalogFromFemaleSeed({ shoeType: "abierto" })
  );
  assert.equal(review.auto_profile_code, null);
  assert.equal(review.rows[0].row_status, "fuera_de_rango");
  assert.equal(review.requires_review, true);
});

test("config V2.2 única: holguras, pie base y engine id", () => {
  assert.equal(ENGINE_ID, "fitAnalyze@v2.2");
  assert.equal(FIT_V2.allowance_closed_cm, 1.0);
  assert.equal(FIT_V2.allowance_open_cm, 1.4);
  assert.equal(FIT_V2.base_size, 35);
  assert.equal(FIT_V2.base_foot_cm, 22.0);
  assert.equal(FIT_V2.progression_cm, 2 / 3);
  const row37 = FEMALE_SHOE_SEED.find((r) => r.size_label === "37");
  assert.equal(row37.measure_cm, 24.3);
  assert.equal(row37.origin, "calculado");
  const row36 = FEMALE_SHOE_SEED.find((r) => r.size_label === "36");
  assert.equal(row36.measure_cm, 23.7);
  assert.equal(row36.origin, "calculado");
  assert.equal(FEMALE_SHOE_SEED_OPEN.find((r) => r.size_label === "37").measure_cm, 24.7);
  assert.equal(PROFILE_META.D.suggested_shift, 1);
  assert.equal(footLengthCm(35, "C"), 22.0);
  assert.equal(footLengthCm(37, "A"), 22.0);
  assert.equal(FOOT_LENGTH_BY_PROFILE.C[37], 23.3);
});

test("bandas continuas V2.2 [min,max) y clasificador racional", () => {
  assert.equal(classifyDeviation(-1.05).code, "A");
  assert.equal(classifyDeviation(-1.0).code, "B");
  assert.equal(classifyDeviation(-0.99).code, "B");
  assert.equal(classifyDeviation(-0.35).code, "B");
  assert.equal(classifyDeviation(-1 / 3).code, "C");
  assert.equal(classifyDeviation(0).code, "C");
  assert.equal(classifyDeviation(0.33).code, "C");
  assert.equal(classifyDeviation(1 / 3).code, "D");
  assert.equal(classifyDeviation(0.35).code, "D");
  assert.equal(classifyDeviation(1.0), null);
  assert.equal(classifyDeviation(-5 / 3 - 0.01), null);
  assert.equal(classifyUsefulMeasure("37", 24.3, "cerrado").code, "C");
  assert.equal(classifyUsefulMeasure("37", 25.0, "cerrado").code, "D");
  assert.equal(classifyUsefulMeasure("37", 24.7, "abierto").code, "C");
  assert.equal(classifyUsefulMeasure("37", 23.0, "cerrado").code, "A");
  assert.equal(classifyUsefulMeasure("37", 22.0, "cerrado").out_of_range, true);
});

test("casos mínimos de aceptación V2.2", () => {
  const cases = [
    ["cerrado", 37, 22.5, null],
    ["cerrado", 37, 22.6, null],
    ["cerrado", 37, 22.7, "A"],
    ["cerrado", 37, 23.3, "A"],
    ["cerrado", 37, 23.4, "B"],
    ["cerrado", 37, 23.9, "B"],
    ["cerrado", 37, 24.0, "C"],
    ["cerrado", 37, 24.6, "C"],
    ["cerrado", 37, 24.7, "D"],
    ["cerrado", 37, 25.3, "D"],
    ["cerrado", 37, 25.4, null],
    ["cerrado", 39, 24.0, "A"],
    ["cerrado", 36, 22.0, "A"],
    ["cerrado", 41, 24.5, null],
    ["abierto", 38, 25.5, "C"],
    ["abierto", 39, 26.0, "C"],
    ["abierto", 37, 22.5, null],
    ["abierto", 36, 24.7, "D"],
  ];
  for (const [shoeType, size, measure, expect] of cases) {
    const got = classifyUsefulMeasure(String(size), measure, shoeType);
    const code = got?.out_of_range ? null : got?.code ?? null;
    assert.equal(code, expect, `${shoeType} ${size}@${measure}`);
  }
  assert.equal(classifyUsefulMeasure("39", 24.0, "cerrado").near_limit, true);
  assert.equal(classifyUsefulMeasure("36", 22.0, "cerrado").near_limit, true);
  assert.equal(dimensionalOffset(39, 24.0, "cerrado").offset, -2);
  assert.equal(dimensionalOffset(36, 22.0, "cerrado").offset, -2);
});

test("casos de negocio V2.2", () => {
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
    if (c.expect_near_limit) {
      assert.equal(result.rows[0].near_limit, true, c.id);
      assert.ok(result.warnings.some((w) => w.startsWith("cerca_limite:")), c.id);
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

test("rangos visuales coinciden con el clasificador mm a mm", () => {
  for (const shoeType of ["cerrado", "abierto"]) {
    const ranges = usefulRangesFor(shoeType);
    for (let size = FIT_V2.size_min; size <= FIT_V2.size_max; size++) {
      const seen = [];
      for (let mm = 150; mm <= 320; mm++) {
        const measure = mm / 10;
        const got = classifyUsefulMeasure(String(size), measure, shoeType);
        const code = got?.out_of_range ? null : got?.code ?? null;
        if (!code) continue;
        seen.push([mm, code]);
        const [min, max] = ranges[size][code];
        assert.ok(measure >= min - 1e-9 && measure <= max + 1e-9, `${shoeType} ${size} ${measure} ${code}`);
      }
      // Sin solapes ni huecos internos entre perfiles consecutivos
      for (let i = 1; i < seen.length; i++) {
        const [mmPrev, codePrev] = seen[i - 1];
        const [mm, code] = seen[i];
        if (mm === mmPrev + 1) {
          const order = { A: 0, B: 1, C: 2, D: 3 };
          assert.ok(order[code] >= order[codePrev], `salto raro ${shoeType} ${size} ${mmPrev}->${mm}`);
          if (code !== codePrev) {
            assert.equal(order[code], order[codePrev] + 1, `hueco/solape ${shoeType} ${size}`);
          }
        }
      }
      // Extremos del rango visual deben clasificar al mismo perfil
      for (const code of ["A", "B", "C", "D"]) {
        const [min, max] = ranges[size][code];
        assert.equal(classifyUsefulMeasure(String(size), min, shoeType).code, code);
        assert.equal(classifyUsefulMeasure(String(size), max, shoeType).code, code);
      }
    }
  }
  assert.deepEqual(USEFUL_RANGES_CLOSED[37].C, [24.0, 24.6]);
  assert.deepEqual(USEFUL_RANGES_OPEN[37].C, [24.4, 25.0]);
});

test("precisión de ingreso 1 mm", () => {
  assert.equal(measureToMm(24.0).ok, true);
  assert.equal(measureToMm(24.05).ok, false);
  assert.equal(classifyUsefulMeasure("37", 24.05, "cerrado").precision_error, "precision_invalida");
});

test("equivalencias nominales no alteran el perfil dimensional", () => {
  assert.equal(NOMINAL_SYSTEMS.EUR.orientative_shift_to_fyl, -1);
  assert.equal(NOMINAL_SYSTEMS.BRA.orientative_shift_to_fyl, 1);
  assert.equal(NOMINAL_SYSTEMS.USA.orientative_shift_to_fyl, null);

  const eur = evaluateNominalReference(37, "EUR");
  assert.equal(eur.nominal_probable, "36");
  assert.equal(eur.orientative_profile, "B");

  const result = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "abierto",
      baseType: "individual",
      nominalSystem: "EUR",
      measurements: [{ size_label: "37", measure_cm: 22.5 }],
    },
    catalogFromFemaleSeed({ shoeType: "abierto" })
  );
  assert.equal(result.auto_profile_code, null);
  assert.equal(result.nominal.orientative_profile, "B");
  assert.equal(result.nominal.nominal_probable, "36");
  assert.equal(result.nominal_dimensional_discrepancy, true);
  assert.ok(result.warnings.some((w) => w.startsWith("discrepancia_nominal_dimensional")));

  const unknown = analyzeFit(
    {
      familyCode: "femenino",
      shoeType: "abierto",
      baseType: "individual",
      nominalSystem: "UNKNOWN",
      measurements: [{ size_label: "37", measure_cm: 22.5 }],
    },
    catalogFromFemaleSeed({ shoeType: "abierto" })
  );
  assert.equal(unknown.auto_profile_code, null);
  assert.equal(unknown.nominal.orientative_profile, null);
  assert.equal(unknown.nominal_dimensional_discrepancy, false);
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
