// Presentación operativa de equivalencias FYL ↔ fábrica.
// La clave comercial sigue siendo la identidad de stock/SKU.

function cleanSize(value) {
  return String(value ?? "").trim();
}

export function formatSizeWithFactory(commercial, factory) {
  const commercialSize = cleanSize(commercial) || "—";
  const factorySize = cleanSize(factory);
  if (factorySize && factorySize !== commercialSize) {
    return `FYL ${commercialSize} · fábrica ${factorySize}`;
  }
  return `FYL ${commercialSize}`;
}

export function buildFactoryLookup(equivalencesByProduct) {
  const lookup = new Map();
  for (const [productId, rows] of Object.entries(equivalencesByProduct || {})) {
    const sizes = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const commercialSize = cleanSize(row?.commercial_size);
      const factorySize = cleanSize(row?.factory_size);
      if (commercialSize && factorySize) sizes.set(commercialSize, factorySize);
    }
    if (sizes.size > 0) lookup.set(productId, sizes);
  }
  return lookup;
}
