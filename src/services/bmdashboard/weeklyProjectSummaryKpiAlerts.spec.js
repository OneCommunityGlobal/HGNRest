const {
  evaluateWasteAlert,
  evaluateRentalAlert,
  evaluateStockAlert,
} = require('./weeklyProjectSummaryKpiAlerts');
const { calculateDatedMetrics } = require('./weeklyProjectSummaryKpiCalculations');

const waste = (value) => ({
  value,
  unit: '%',
  availability: 'PERIOD_COMPARABLE',
  unavailableReason: null,
});
const rental = {
  availability: 'AVAILABLE',
  statusVerified: true,
  status: 'ACTIVE',
  dueDateVerified: true,
  dueAt: '2024-05-04T12:00:00Z',
};
const rentalConfig = { warningHours: 72, asOf: '2024-05-01T12:00:00Z' };
const stock = {
  availability: 'AVAILABLE',
  verified: true,
  projectId: 'project-a',
  materialId: 'material-a',
  value: 10,
  unit: 'kg',
};
const reorder = { ...stock, value: 10 };

function expectUnavailable(result) {
  expect(result).toEqual({
    availability: 'UNAVAILABLE',
    severity: null,
    explanation: null,
    unavailableReason: expect.any(String),
  });
  expect(result.unavailableReason.length).toBeGreaterThan(0);
}

describe('waste alert', () => {
  test.each([
    [10.1, 'warning'],
    [10, 'normal'],
    [0, 'normal'],
  ])('evaluates a verified waste value of %s against the target', (value, severity) => {
    expect(evaluateWasteAlert(waste(value), { targetPercentage: 10 })).toEqual({
      availability: 'AVAILABLE',
      severity,
      explanation: expect.stringContaining(`${value}%`),
      unavailableReason: null,
    });
  });

  test.each([undefined, null, -1, 101, Infinity, NaN, '10'])(
    'does not invent a missing or invalid target: %p',
    (targetPercentage) => {
      expectUnavailable(evaluateWasteAlert(waste(10), { targetPercentage }));
    },
  );

  test.each([
    undefined,
    null,
    {},
    { ...waste(10), availability: 'PARTIAL' },
    { ...waste(10), availability: 'UNAVAILABLE' },
    { ...waste(10), unit: 'kg' },
    { ...waste(10), unavailableReason: 'Incompatible units' },
    { ...waste(null) },
    { ...waste(101) },
    { ...waste(NaN) },
  ])('does not classify unverified waste data: %p', (metric) => {
    expectUnavailable(evaluateWasteAlert(metric, { targetPercentage: 10 }));
  });

  test('uses the existing waste calculation and refuses incomplete or incompatible records', () => {
    const material = (unit) => ({
      itemType: { unit },
      purchaseRecord: [],
      updateRecord: [{ date: '2024-01-02', quantityUsed: 8, quantityWasted: 2 }],
    });
    const complete = calculateDatedMetrics([], [material('kg')], '2024-01-02', '2024-01-02');
    expect(evaluateWasteAlert(complete.wastePercentage, { targetPercentage: 10 }).severity).toBe(
      'warning',
    );
    const partial = calculateDatedMetrics([], [material('kg')], '2024-01-01', '2024-01-02');
    expectUnavailable(evaluateWasteAlert(partial.wastePercentage, { targetPercentage: 10 }));
    const incompatible = calculateDatedMetrics(
      [],
      [material('kg'), material('litres')],
      '2024-01-02',
      '2024-01-02',
    );
    expectUnavailable(evaluateWasteAlert(incompatible.wastePercentage, { targetPercentage: 10 }));
  });
});

describe('rental alert', () => {
  test.each([
    ['2024-05-01T11:59:59Z', 'critical'],
    ['2024-05-01T12:00:00Z', 'warning'],
    ['2024-05-04T12:00:00Z', 'warning'],
    ['2024-05-04T12:00:00.001Z', 'normal'],
    ['2024-05-04T14:00:00+02:00', 'warning'],
  ])('evaluates the UTC deadline %s at the 72-hour boundary', (dueAt, severity) => {
    expect(evaluateRentalAlert({ ...rental, dueAt }, rentalConfig)).toMatchObject({
      availability: 'AVAILABLE',
      severity,
      explanation: expect.any(String),
      unavailableReason: null,
    });
  });

  test('never treats a verified returned rental as overdue', () => {
    const returned = { ...rental, status: 'RETURNED', dueAt: '2020-01-01T00:00:00Z' };
    expect(evaluateRentalAlert(returned, rentalConfig)).toMatchObject({
      severity: 'normal',
      explanation: expect.stringContaining('returned'),
    });
  });

  test.each([
    undefined,
    null,
    {},
    { ...rental, availability: 'PARTIAL' },
    { ...rental, statusVerified: false },
    { ...rental, status: 'UNKNOWN' },
    { ...rental, status: 'Rented' },
    { ...rental, dueDateVerified: false },
    { ...rental, dueAt: '2024-05-01' },
    { ...rental, dueAt: '2024-05-01T12:00:00' },
    { ...rental, dueAt: '2024-02-30T12:00:00Z' },
    { ...rental, dueAt: '2024-05-01T12:00:00-00:00' },
  ])('does not classify incomplete or unverified rentals: %p', (record) => {
    expectUnavailable(evaluateRentalAlert(record, rentalConfig));
  });

  test.each([
    undefined,
    {},
    { ...rentalConfig, warningHours: -1 },
    { ...rentalConfig, warningHours: Infinity },
    { ...rentalConfig, warningHours: '72' },
    { ...rentalConfig, asOf: '2024-05-01' },
    { ...rentalConfig, asOf: new Date('invalid') },
  ])('requires an explicit valid warning window and UTC reference: %p', (config) => {
    expectUnavailable(evaluateRentalAlert(rental, config));
  });

  test('accepts verified Date objects and an explicit zero-hour warning window', () => {
    const result = evaluateRentalAlert(
      { ...rental, dueAt: new Date('2024-05-01T12:00:00Z') },
      { warningHours: 0, asOf: new Date('2024-05-01T12:00:00Z') },
    );
    expect(result.severity).toBe('warning');
  });
});

describe('stock alert', () => {
  test.each([
    [9, 'warning'],
    [10, 'warning'],
    [11, 'normal'],
    [0, 'warning'],
  ])('evaluates verified stock %s against the reorder level', (value, severity) => {
    expect(evaluateStockAlert({ ...stock, value }, reorder)).toMatchObject({
      availability: 'AVAILABLE',
      severity,
      explanation: expect.any(String),
      unavailableReason: null,
    });
  });

  test.each([
    undefined,
    null,
    {},
    { ...reorder, verified: false },
    { ...reorder, availability: 'PARTIAL' },
    { ...reorder, value: null },
    { ...reorder, value: -1 },
    { ...reorder, unit: 'litres' },
    { ...reorder, unit: 'KG' },
    { ...reorder, projectId: 'project-b' },
    { ...reorder, materialId: 'material-b' },
  ])('does not substitute an invalid or unrelated reorder level: %p', (level) => {
    expectUnavailable(evaluateStockAlert(stock, level));
  });

  test.each([
    undefined,
    null,
    {},
    { ...stock, verified: false },
    { ...stock, availability: 'PARTIAL' },
    { ...stock, value: null },
    { ...stock, value: Infinity },
  ])('does not classify incomplete stock: %p', (record) => {
    expectUnavailable(evaluateStockAlert(record, reorder));
  });

  test('keeps project evaluations independent and does not mutate caller inputs', () => {
    const otherStock = { ...stock, projectId: 'project-b', value: 20 };
    const otherReorder = { ...reorder, projectId: 'project-b' };
    const before = JSON.stringify({ stock, reorder, otherStock, otherReorder });
    expect(evaluateStockAlert(stock, reorder).severity).toBe('warning');
    expect(evaluateStockAlert(otherStock, otherReorder).severity).toBe('normal');
    expectUnavailable(evaluateStockAlert(otherStock, reorder));
    expect(JSON.stringify({ stock, reorder, otherStock, otherReorder })).toBe(before);
  });
});
