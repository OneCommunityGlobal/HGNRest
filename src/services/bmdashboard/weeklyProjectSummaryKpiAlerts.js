const HOUR_MS = 3600000;
const DATE_LENGTH = 10;
const ISO_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function unavailable(reason) {
  return {
    availability: 'UNAVAILABLE',
    severity: null,
    explanation: null,
    unavailableReason: reason,
  };
}

function evaluated(severity, explanation) {
  return { availability: 'AVAILABLE', severity, explanation, unavailableReason: null };
}

function nonnegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function timestamp(value) {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value !== 'string' || value.endsWith('-00:00')) return null;
  const match = ISO_TIMESTAMP.exec(value);
  if (!match) return null;
  const date = new Date(`${match[1]}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, DATE_LENGTH) !== match[1]) {
    return null;
  }
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function evaluateWasteAlert(metric, config) {
  const target = config?.targetPercentage;
  if (!nonnegative(target) || target > 100) {
    return unavailable('A valid waste target percentage from 0 to 100 is required.');
  }
  if (
    metric?.availability !== 'PERIOD_COMPARABLE' ||
    metric.unit !== '%' ||
    !nonnegative(metric.value) ||
    metric.value > 100 ||
    metric.unavailableReason
  ) {
    return unavailable('A complete, unit-compatible waste percentage is required.');
  }
  return metric.value > target
    ? evaluated(
        'warning',
        `Waste percentage ${metric.value}% exceeds the configured target ${target}%.`,
      )
    : evaluated(
        'normal',
        `Waste percentage ${metric.value}% does not exceed the configured target ${target}%.`,
      );
}

function evaluateRentalAlert(rental, config) {
  const hours = config?.warningHours;
  if (!nonnegative(hours)) {
    return unavailable('A valid rental warning window in hours is required.');
  }
  const window = hours * HOUR_MS;
  if (!Number.isFinite(window) || window > Number.MAX_SAFE_INTEGER) {
    return unavailable('A valid rental warning window in hours is required.');
  }
  const now = timestamp(config?.asOf);
  if (now === null) return unavailable('A valid timestamp with an explicit timezone is required.');
  if (rental?.availability !== 'AVAILABLE' || rental.statusVerified !== true) {
    return unavailable('The rental activity or return status is not verified.');
  }
  if (rental.status === 'RETURNED')
    return evaluated('normal', 'The rental is verified as returned.');
  if (rental.status !== 'ACTIVE')
    return unavailable('The rental activity or return status is not verified.');
  const due = timestamp(rental.dueAt);
  if (rental.dueDateVerified !== true || due === null) {
    return unavailable('The active rental due timestamp is not verified.');
  }
  const remaining = due - now;
  if (!Number.isSafeInteger(remaining)) {
    return unavailable('The rental due timestamp is outside the supported comparison range.');
  }
  if (remaining < 0) return evaluated('critical', 'The verified active rental is overdue.');
  if (remaining <= window) {
    return evaluated(
      'warning',
      'The verified active rental is due within the configured warning window.',
    );
  }
  return evaluated(
    'normal',
    'The verified active rental is outside the configured warning window.',
  );
}

function validQuantity(record) {
  return (
    record?.availability === 'AVAILABLE' &&
    record.verified === true &&
    nonnegative(record.value) &&
    ['projectId', 'materialId', 'unit'].every(
      (field) => typeof record[field] === 'string' && record[field].trim(),
    )
  );
}

function evaluateStockAlert(stock, reorder) {
  if (!validQuantity(stock)) {
    return unavailable('Verified current stock, project, material and unit are required.');
  }
  if (
    !validQuantity(reorder) ||
    reorder.projectId !== stock.projectId ||
    reorder.materialId !== stock.materialId ||
    reorder.unit.trim() !== stock.unit.trim()
  ) {
    return unavailable(
      'A verified reorder level for the same project, material and unit is required.',
    );
  }
  return stock.value <= reorder.value
    ? evaluated(
        'warning',
        `Available stock is at or below the verified reorder level (${reorder.value} ${reorder.unit.trim()}).`,
      )
    : evaluated(
        'normal',
        `Available stock is above the verified reorder level (${reorder.value} ${reorder.unit.trim()}).`,
      );
}

module.exports = { evaluateWasteAlert, evaluateRentalAlert, evaluateStockAlert };
