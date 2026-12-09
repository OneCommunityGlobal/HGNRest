const mongoose = require('mongoose');

const MILLISECONDS_PER_DAY = 86400000;

/** Parse a calendar date strictly, rejecting JavaScript's rollover of impossible dates. */
function parseDate(value, field) {
  if (value === undefined) return undefined;
  const date =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T00:00:00.000Z`)
      : new Date(Number.NaN);
  if (Number.isNaN(date.getTime()) || date.toISOString().split('T')[0] !== value) {
    throw new Error(`${field} must be a valid YYYY-MM-DD date`);
  }
  return date;
}

/** Build exact project and inclusive UTC history filters; omitted bounds are unrestricted. */
function parseWasteFilters({ projectId, startDate, endDate }) {
  const query = {};
  if (projectId !== undefined) {
    if (typeof projectId !== 'string' || !/^[a-f\d]{24}$/i.test(projectId)) {
      throw new Error('projectId must be a valid ObjectId');
    }
    query.project = new mongoose.Types.ObjectId(projectId);
  }
  const start = parseDate(startDate, 'startDate');
  const end = parseDate(endDate, 'endDate');
  if (start && end && start > end) throw new Error('startDate must not be after endDate');
  // Include every millisecond of the end day, including today, without local timezone shifts.
  if (end) end.setTime(end.getTime() + MILLISECONDS_PER_DAY - 1);
  return { query, start, end };
}

/** Sum historical consumption by material type, never using purchase or cumulative stock totals. */
function summarizeWaste(materials, { start, end }) {
  const totals = new Map();
  materials.forEach(({ itemType, updateRecord = [] }) => {
    // A deleted reference cannot provide an actual material name.
    if (!itemType?._id || !itemType.name) return;
    const materialId = String(itemType._id);
    const row = totals.get(materialId) || {
      materialId,
      materialName: itemType.name,
      totalUsed: 0,
      totalWasted: 0,
    };
    updateRecord.forEach(({ date, quantityUsed, quantityWasted }) => {
      // Skip the whole record if either quantity is invalid; do not coerce strings or round decimals.
      if (
        !Number.isFinite(quantityUsed) ||
        quantityUsed < 0 ||
        !Number.isFinite(quantityWasted) ||
        quantityWasted < 0
      )
        return;
      const timestamp = date === null || date === undefined ? Number.NaN : new Date(date).getTime();
      if (!Number.isFinite(timestamp) || (start && timestamp < start) || (end && timestamp > end))
        return;
      row.totalUsed += quantityUsed;
      row.totalWasted += quantityWasted;
    });
    totals.set(materialId, row);
  });
  return [...totals.values()]
    .filter(({ totalUsed, totalWasted }) => totalUsed + totalWasted > 0)
    .map((row) => ({
      ...row,
      // Weight by consumption through summation, rather than averaging per-record percentages.
      wastagePercentage: Number(
        ((row.totalWasted / (row.totalUsed + row.totalWasted)) * 100).toFixed(2),
      ),
    }))
    .sort(
      (a, b) =>
        b.wastagePercentage - a.wastagePercentage || a.materialId.localeCompare(b.materialId),
    );
}

module.exports = { parseWasteFilters, summarizeWaste };
