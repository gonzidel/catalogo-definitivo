import assert from "node:assert/strict";
import test from "node:test";

// Copia mínima de la regla exportada (el módulo admin usa import maps del browser).
function escapeRegExp(raw) {
  return String(raw || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function productNameMatchesManualTerm(name, term) {
  const n = String(name || "").trim().toLowerCase();
  const t = String(term || "").trim().toLowerCase();
  if (!n || !t) return false;
  if (n === t) return true;

  if (n.startsWith(t)) {
    const next = n[t.length];
    if (next == null) return true;
    if (/^\d+$/.test(t) && /\d/.test(next)) return false;
    return true;
  }

  const re = new RegExp(`(^|[^0-9])${escapeRegExp(t)}(?![0-9])`, "i");
  return re.test(n);
}

test("53 no arrastra 353/553/R2553", () => {
  assert.equal(productNameMatchesManualTerm("53", "53"), true);
  assert.equal(productNameMatchesManualTerm("Z53", "53"), true);
  assert.equal(productNameMatchesManualTerm("CR53", "53"), true);
  assert.equal(productNameMatchesManualTerm("353", "53"), false);
  assert.equal(productNameMatchesManualTerm("553", "53"), false);
  assert.equal(productNameMatchesManualTerm("R2553", "53"), false);
  assert.equal(productNameMatchesManualTerm("530", "53"), false);
  assert.equal(productNameMatchesManualTerm("B530", "53"), false);
});

test("prefijo no numérico sigue funcionando", () => {
  assert.equal(productNameMatchesManualTerm("ADO", "AD"), true);
  assert.equal(productNameMatchesManualTerm("Calzado", "XYZ"), false);
  assert.equal(productNameMatchesManualTerm("B6180", "B61"), true);
});
