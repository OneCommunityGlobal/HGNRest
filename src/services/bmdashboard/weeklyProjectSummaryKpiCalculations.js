const {
  calculateStockRatio,
  getStockHealthStatus,
} = require('../../controllers/bmdashboard/materialInsightsCalculations');

const DAY = 86400000;
const HOUR = 3600000;
const WEEK_DAYS = 7;
const MONTH_DAYS = 30;
const MAX_TREND_DAYS = 90;
const DATE_LENGTH = 10;
const PERIODS = [WEEK_DAYS, MONTH_DAYS, MAX_TREND_DAYS];
const INCOMPATIBLE_UNITS = 'Material usage records have incompatible units.';
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const DATED_STRING =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;
const INTERVAL_CLOCK_TOLERANCE_MS = 10;
const EMPTY_COMPARISONS = () => ({ wow: null, mom: null });

function metric(value, unit, availability, reason = null) {
  return {
    value,
    unit,
    availability,
    unavailableReason: reason,
    trend: null,
    comparisons: EMPTY_COMPARISONS(),
    alerts: null,
  };
}

function dateMillis(value) {
  if (!(value instanceof Date) && typeof value !== 'string') return null;
  if (typeof value === 'string') {
    if (!DATED_STRING.test(value)) return null;
    const datePart = value.slice(0, DATE_LENGTH);
    const date = new Date(`${datePart}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, DATE_LENGTH) !== datePart) {
      return null;
    }
  }
  const result = new Date(value).getTime();
  return Number.isFinite(result) ? result : null;
}

function validNumber(value, min = 0) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min;
}

function key(ms) {
  return new Date(ms).toISOString().slice(0, DATE_LENGTH);
}

function createSeries() {
  return { days: new Map(), undated: false };
}

function addDay(series, day, { numerator = 0, denominator = 0, invalid = false, unit } = {}) {
  const entry = series.days.get(day) || {
    numerator: 0,
    denominator: 0,
    invalid: false,
    recorded: false,
    units: new Set(),
  };
  if (
    !Number.isFinite(entry.numerator + numerator) ||
    !Number.isFinite(entry.denominator + denominator)
  ) {
    entry.invalid = true;
    series.days.set(day, entry);
    return;
  }
  entry.numerator += numerator;
  entry.denominator += denominator;
  entry.invalid ||= invalid;
  entry.recorded ||= !invalid;
  if (unit) entry.units.add(unit);
  series.days.set(day, entry);
}

function markInvalid(series, date) {
  const ms = dateMillis(date);
  if (ms === null) series.undated = true;
  else addDay(series, key(ms), { invalid: true });
}

function calculateHours(logs, lower, upper) {
  const series = createSeries();
  const intervalsByMember = new Map();
  logs.forEach((log) => {
    if (!Array.isArray(log.intervals)) {
      series.undated = true;
      return;
    }
    if (!log.intervals.length) series.undated = true;
    const recordedDuration = log.intervals.reduce((total, interval) => {
      const start = dateMillis(interval?.startTime);
      const end = dateMillis(interval?.endTime);
      return start !== null && end !== null && end >= start ? total + end - start : total;
    }, 0);
    if (
      validNumber(log.totalElapsedTime) &&
      log.totalElapsedTime > recordedDuration + INTERVAL_CLOCK_TOLERANCE_MS
    ) {
      series.undated = true;
    }
    if (log.currentIntervalStarted) {
      const start = dateMillis(log.currentIntervalStarted);
      if (start === null || start < upper) series.undated = true;
    }
    log.intervals.forEach((interval) => {
      const start = dateMillis(interval?.startTime);
      const end = dateMillis(interval?.endTime);
      if (
        start === null ||
        end === null ||
        end < start ||
        end > Date.now() ||
        !OBJECT_ID.test(String(log.member))
      ) {
        markInvalid(series, interval?.startTime);
        series.undated = true;
        return;
      }
      if (start >= upper || end < lower || (end === lower && start < end)) return;
      const member = String(log.member).toLowerCase();
      const intervals = intervalsByMember.get(member) || [];
      intervals.push([Math.max(start, lower), Math.min(end, upper)]);
      intervalsByMember.set(member, intervals);
    });
  });
  intervalsByMember.forEach((intervals) => {
    intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [];
    intervals.forEach(([start, end]) => {
      const last = merged[merged.length - 1];
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    });
    merged.forEach(([start, end]) => {
      if (start === end && start < upper) addDay(series, key(start));
      for (let cursor = start; cursor < end; ) {
        const next = Math.min(end, Math.floor(cursor / DAY) * DAY + DAY);
        addDay(series, key(cursor), { numerator: (next - cursor) / HOUR });
        cursor = next;
      }
    });
  });
  return series;
}

function calculateMaterials(materials) {
  const cost = createSeries();
  const waste = createSeries();
  const purchases = [];
  let purchaseIncomplete = false;
  materials.forEach((material) => {
    if (!Array.isArray(material.purchaseRecord)) {
      cost.undated = true;
      purchaseIncomplete = true;
    } else {
      material.purchaseRecord.forEach((record) => {
        if (record?.status === 'Pending' || record?.status === 'Rejected') return;
        if (record?.status !== 'Approved') {
          markInvalid(cost, record?.date);
          purchaseIncomplete = true;
          return;
        }
        const date = dateMillis(record.date);
        const quantityValid = validNumber(record.quantity, Number.MIN_VALUE);
        if (
          date === null ||
          date > Date.now() ||
          !quantityValid ||
          !validNumber(record.unitPrice, Number.MIN_VALUE)
        ) {
          markInvalid(cost, record.date);
        } else {
          const amount = record.quantity * record.unitPrice;
          if (Number.isFinite(amount) && amount > 0) addDay(cost, key(date), { numerator: amount });
          else markInvalid(cost, record.date);
        }
        purchases.push({ material, record, date, quantityValid });
      });
    }
    if (!Array.isArray(material.updateRecord)) {
      waste.undated = true;
      return;
    }
    let recordedUsed = 0;
    let recordedWasted = 0;
    material.updateRecord.forEach((record) => {
      const date = dateMillis(record?.date);
      const unit = material.itemType?.unit;
      if (
        date === null ||
        date > Date.now() ||
        typeof unit !== 'string' ||
        !unit.trim() ||
        !validNumber(record.quantityUsed) ||
        !validNumber(record.quantityWasted) ||
        !Number.isFinite(record.quantityUsed + record.quantityWasted)
      ) {
        markInvalid(waste, record?.date);
        return;
      }
      recordedUsed += record.quantityUsed;
      recordedWasted += record.quantityWasted;
      addDay(waste, key(date), {
        numerator: record.quantityWasted,
        denominator: record.quantityUsed + record.quantityWasted,
        unit: unit.trim(),
      });
    });
    if (
      (validNumber(material.stockUsed) && material.stockUsed > recordedUsed) ||
      (validNumber(material.stockWasted) && material.stockWasted > recordedWasted)
    ) {
      waste.undated = true;
    }
  });
  // The purchase date defaults to a module-load timestamp and has no provenance.
  if (purchases.length) cost.undated = true;
  return { cost, waste, purchases, purchaseIncomplete };
}

function periodValue(series, start, end, ratio) {
  let numerator = 0;
  let denominator = 0;
  let observed = 0;
  let incomplete = series.undated;
  const units = new Set();
  for (let day = start; day < end; day += DAY) {
    const entry = series.days.get(key(day));
    if (!entry) {
      incomplete = true;
    } else {
      if (entry.invalid) incomplete = true;
      observed += Number(entry.recorded);
      numerator += entry.numerator;
      denominator += entry.denominator;
      entry.units.forEach((unit) => units.add(unit));
    }
  }
  const finite = Number.isFinite(numerator) && Number.isFinite(denominator);
  const incompatibleUnits = units.size > 1;
  const denominatorDefined = !ratio || denominator > 0;
  let value = null;
  if (finite && !incompatibleUnits && observed && denominatorDefined) {
    value = ratio ? (numerator / denominator) * 100 : numerator;
  }
  return {
    value,
    incompatibleUnits,
    complete: finite && !incompatibleUnits && !incomplete && observed > 0 && denominatorDefined,
  };
}

function datedMetric(series, unit, { start, end, ratio = false }) {
  const result = periodValue(series, start, end, ratio);
  let reason = 'Some dates have no records or contain incomplete or undated data.';
  if (result.incompatibleUnits) reason = INCOMPATIBLE_UNITS;
  else if (ratio && result.value === null) {
    reason = 'No valid usage was recorded or the usage-plus-waste denominator is zero.';
  }
  let availability = 'PARTIAL';
  if (result.value === null) availability = 'UNAVAILABLE';
  else if (result.complete) availability = 'PERIOD_COMPARABLE';
  const output = metric(result.value, unit, availability, result.complete ? null : reason);
  output.trend = { timezone: 'UTC', series: {}, unavailableReasons: {} };
  PERIODS.forEach((days) => {
    const buckets = [];
    const incompatible =
      ratio && periodValue(series, end - days * DAY, end, ratio).incompatibleUnits;
    if (incompatible) output.trend.unavailableReasons[String(days)] = INCOMPATIBLE_UNITS;
    for (let cursor = end - days * DAY; cursor < end; cursor += DAY) {
      const bucket = periodValue(series, cursor, cursor + DAY, ratio);
      buckets.push({
        date: key(cursor),
        value: incompatible ? null : bucket.value,
        complete: !incompatible && result.complete && bucket.complete,
      });
    }
    output.trend.series[String(days)] = buckets;
  });
  const comparison = (days) => {
    if (
      !result.complete ||
      periodValue(series, end - 2 * days * DAY, end, ratio).incompatibleUnits
    ) {
      return null;
    }
    const current = periodValue(series, end - days * DAY, end, ratio);
    const previous = periodValue(series, end - 2 * days * DAY, end - days * DAY, ratio);
    if (!current.complete || !previous.complete) return null;
    let change = null;
    if (previous.value !== 0) change = ((current.value - previous.value) / previous.value) * 100;
    else if (current.value === 0) change = 0;
    return {
      current: current.value,
      previous: previous.value,
      percentageChange: Number.isFinite(change) ? change : null,
    };
  };
  output.comparisons = { wow: comparison(WEEK_DAYS), mom: comparison(MONTH_DAYS) };
  return output;
}

function mostBought(purchases, start, end, purchaseIncomplete) {
  const groups = new Map();
  let incomplete = purchaseIncomplete;
  purchases.forEach(({ material, record, date, quantityValid }) => {
    if (date === null || date > Date.now()) {
      incomplete = true;
      return;
    }
    if (date < start || date >= end) return;
    const type = material.itemType;
    if (
      !quantityValid ||
      !type?._id ||
      typeof type.name !== 'string' ||
      !type.name.trim() ||
      typeof type.unit !== 'string' ||
      !type.unit.trim()
    ) {
      incomplete = true;
      return;
    }
    const id = String(type._id);
    const group = groups.get(id) || {
      materialId: id,
      name: type.name,
      unit: type.unit,
      approvedRequestCount: 0,
    };
    group.approvedRequestCount += 1;
    groups.set(id, group);
  });
  const ranked = [...groups.values()].sort((a, b) => {
    const countDifference = b.approvedRequestCount - a.approvedRequestCount;
    if (countDifference) return countDifference;
    if (a.materialId < b.materialId) return -1;
    if (a.materialId > b.materialId) return 1;
    return 0;
  });
  let reason = 'No approved requests with valid material details exist for this period.';
  if (ranked.length) {
    reason = 'Request dates may be defaulted and approval does not establish a completed purchase.';
  } else if (incomplete) {
    reason = 'Some purchase request records are incomplete.';
  }
  return metric(ranked[0] || null, null, ranked.length ? 'PARTIAL' : 'UNAVAILABLE', reason);
}

function calculateDatedMetrics(logs, materials, startDate, endDate) {
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`) + DAY;
  const lower = Math.min(start, end - MAX_TREND_DAYS * DAY);
  const hours = calculateHours(logs, lower, end);
  const { cost, waste, purchases, purchaseIncomplete } = calculateMaterials(materials);
  const today = new Date().toISOString().slice(0, DATE_LENGTH);
  if (endDate === today) {
    [hours, cost, waste].forEach((series) => addDay(series, today, { invalid: true }));
  }
  const materialsCost = datedMetric(cost, null, { start, end });
  materialsCost.trend = null;
  materialsCost.comparisons = EMPTY_COMPARISONS();
  if (purchases.length) {
    materialsCost.unavailableReason =
      'Invalid or defaulted prices are excluded; request dates and completed purchases are unverified, and unknown currencies may differ.';
  }
  return {
    hours: datedMetric(hours, 'hours', { start, end }),
    materialsCost,
    wastePercentage: datedMetric(waste, '%', { start, end, ratio: true }),
    mostBoughtMaterial: mostBought(purchases, start, end, purchaseIncomplete),
  };
}

function calculateStockHealth(materials) {
  const counts = { healthy: 0, low: 0, critical: 0 };
  let unknown = 0;
  materials.forEach((material) => {
    const { stockBought, stockAvailable } = material;
    if (
      !validNumber(stockBought, Number.MIN_VALUE) ||
      !validNumber(stockAvailable, Number.MIN_VALUE) ||
      stockAvailable > stockBought
    ) {
      unknown += 1;
      return;
    }
    const ratio = calculateStockRatio(stockAvailable, stockBought);
    counts[getStockHealthStatus(ratio)] += 1;
  });
  const total = counts.healthy + counts.low + counts.critical;
  const output = metric(
    total ? { ...counts, unknown } : null,
    null,
    total ? 'PARTIAL' : 'UNAVAILABLE',
    'Stock counters can include unapproved requests or defaulted and incomplete values.',
  );
  output.alerts = {
    availability: 'UNAVAILABLE',
    unavailableReason: 'Project-specific reorder thresholds are not available.',
  };
  return output;
}

module.exports = { calculateDatedMetrics, calculateStockHealth };
