const FOOD_CATEGORIES = [
  'Vegetables',
  'Grains & Legumes',
  'Dairy',
  'Oils & Condiments',
  'Preserved Foods',
];

const CRITICAL_REORDER_FRACTION = 0.5;

function getStockStatus({ presentQuantity, reorderAt }) {
  if (!Number.isFinite(presentQuantity) || !Number.isFinite(reorderAt)) return 'unknown';
  if (presentQuantity <= reorderAt * CRITICAL_REORDER_FRACTION) return 'critical';
  if (presentQuantity <= reorderAt) return 'warning';
  return 'healthy';
}

function summarizeIngredients(items) {
  const groups = new Map(FOOD_CATEGORIES.map((name) => [name, []]));
  let uncategorizedCount = 0;
  items.forEach((item) => {
    const group = groups.get(item.foodCategory);
    if (group) group.push(item);
    else uncategorizedCount += 1;
  });

  const categories = [];
  groups.forEach((group, name) => {
    if (!group.length) return;

    const quantities = new Map();
    const statuses = new Set();
    let inStock = 0;
    let fillTotal = 0;
    let measured = 0;

    group.forEach((item) => {
      const { presentQuantity, storedQuantity } = item;
      statuses.add(getStockStatus(item));
      if (!Number.isFinite(presentQuantity) || presentQuantity < 0) return;

      if (presentQuantity > 0) {
        inStock += 1;
        const unit = item.unit?.trim();
        if (unit) quantities.set(unit, (quantities.get(unit) || 0) + presentQuantity);
      }

      // Average individual fill levels so a large weight cannot outweigh a volume.
      if (storedQuantity > 0 || (storedQuantity === 0 && presentQuantity === 0)) {
        fillTotal += storedQuantity ? Math.min(presentQuantity / storedQuantity, 1) : 0;
        measured += 1;
      }
    });

    categories.push({
      name,
      itemCount: group.length,
      inStock,
      percentage: measured ? Math.round((fillTotal / measured) * 100) : null,
      status: ['critical', 'warning', 'unknown', 'healthy'].find((value) => statuses.has(value)),
      quantities: Array.from(quantities, ([unit, quantity]) => ({ unit, quantity })),
    });
  });

  return { categories, uncategorizedCount };
}

module.exports = { FOOD_CATEGORIES, getStockStatus, summarizeIngredients };
