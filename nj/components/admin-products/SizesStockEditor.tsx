"use client";

import { useEffect, useState } from "react";
import { getVariantSizes, saveVariantSizes, type SizeStockRow } from "@/lib/products/variants";

interface SizesStockEditorProps {
  variantId: string;
  skuBase: string;
}

export default function SizesStockEditor({ variantId, skuBase }: SizesStockEditorProps) {
  const [sizesText, setSizesText] = useState("");
  const [stock, setStock] = useState<Record<string, number>>({});
  /** Cantidades que tenía la base al mostrarlas; el servidor las compara para no pisar ventas. */
  const [loaded, setLoaded] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    getVariantSizes(variantId).then((rows: SizeStockRow[]) => {
      setSizesText(rows.map((r) => r.size).join(", "));
      const map: Record<string, number> = {};
      for (const r of rows) map[r.size] = r.stock_qty;
      setStock(map);
      setLoaded(map);
    }).catch(() => setStatus({ text: "No se pudo cargar el stock. Recargá la página.", error: true }));
  }, [variantId]);

  function handleGenerate() {
    const sizes = sizesText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    setStock((prev) => {
      const next: Record<string, number> = {};
      for (const s of sizes) next[s] = prev[s] ?? 0;
      return next;
    });
  }

  async function handleSave() {
    const items = Object.entries(stock).map(([size, stock_qty]) => ({
      size,
      stock_qty,
      ...(loaded[size] === undefined ? {} : { expected_qty: loaded[size] }),
    }));
    if (items.length === 0) {
      setStatus({ text: "Generá los talles primero.", error: true });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const { generalStock, conflicts } = await saveVariantSizes(variantId, skuBase, items);
      if (conflicts.length > 0) {
        setLoaded((prev) => ({ ...prev, ...Object.fromEntries(conflicts.map((c) => [c.size, c.current])) }));
        const detail = conflicts
          .map((c) => `talle ${c.size}: había ${c.expected}, ahora hay ${c.current} y vos pusiste ${c.wanted}`)
          .join("; ");
        setStatus({
          text: `El stock cambió mientras editabas (${detail}). No se guardó nada. Revisá el número y volvé a guardar.`,
          error: true,
        });
        return;
      }
      if (generalStock) {
        setStock((prev) => Object.fromEntries(Object.keys(prev).map((s) => [s, generalStock[s] ?? prev[s]])));
        setLoaded(generalStock);
      }
      setStatus({ text: "Stock guardado." });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : "Error guardando stock", error: true });
    } finally {
      setSaving(false);
    }
  }

  const sizeKeys = Object.keys(stock);

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
        <input
          value={sizesText}
          onChange={(e) => setSizesText(e.target.value)}
          placeholder="35, 36, 37, 38, 39, 40"
          style={{ flex: 1, padding: 6 }}
        />
        <button type="button" onClick={handleGenerate}>
          Generar
        </button>
      </div>

      {sizeKeys.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(70px, 1fr))", gap: 6, marginBottom: 8 }}>
          {sizeKeys.map((size) => (
            <div key={size}>
              <label style={{ fontSize: 10, color: "#666", display: "block" }}>{size}</label>
              <input
                type="number"
                min={0}
                value={stock[size]}
                onChange={(e) =>
                  setStock((prev) => ({ ...prev, [size]: Math.max(0, parseInt(e.target.value, 10) || 0) }))
                }
                style={{ width: "100%", padding: 4 }}
              />
            </div>
          ))}
        </div>
      )}

      <button type="button" onClick={handleSave} disabled={saving}>
        {saving ? "Guardando..." : "Guardar talles y stock"}
      </button>
      {status && (
        <span style={{ marginLeft: 8, fontSize: 11, color: status.error ? "#c00" : "#090" }}>{status.text}</span>
      )}
    </div>
  );
}
