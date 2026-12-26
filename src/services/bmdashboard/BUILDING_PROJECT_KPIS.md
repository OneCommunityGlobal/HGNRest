# Internal Building Management project KPI report

`buildProjectKpiReport(project, { startDate, endDate })` is internal and does not
authorize its caller. The caller must authorize and supply one already-loaded
project; the service queries only that project's ObjectId. There is no KPI route.
The existing synchronous `buildProjectKpiSnapshot(project)` remains unchanged.
Dates must be valid `YYYY-MM-DD` strings, inclusive UTC days, and the end date
must not be in the future. Current stock and membership are snapshots, even
when the selected report period is historical. Legacy string timestamps must
be date-only or ISO timestamps with an explicit timezone; ambiguous local times
and invalid calendar dates are treated as incomplete.

Each metric has `value`, `unit`, `availability`, `unavailableReason`, `trend`,
`comparisons`, and `alerts`. `PARTIAL` values are observed subtotals or
indicators, not verified totals. `UNAVAILABLE` means no defensible value was
found. `CURRENT_ONLY` does not imply historical availability.

## Definitions and limitations

- **Hours:** elapsed time in closed `bmTimelog.intervals` (`startTime`,
  `endTime`), clipped to the period and UTC day. Overlapping intervals for the
  same member are merged; different members' hours are summed. Open, malformed,
  or missing intervals and cumulative time not accounted for by intervals
  make the result partial (a 10 ms clock tolerance is allowed when comparing
  interval lengths with the cumulative counter). Undated `totalElapsedTime`
  and project member hours are never allocated to dates.
- **Materials cost:** approved `buildingMaterial.purchaseRecord` quantity times
  positive finite unit price, for records dated in the period. Invalid and
  defaulted zero prices are not included. The schema has no currency field, so
  the report's unit is null rather than claiming USD, and unknown currencies
  could differ. The partial subtotal is an arithmetic request indicator, not
  comparable or verified spending. Approval is of a request, not
  proof of a completed purchase, and its date may be a static schema default.
  Consequently any observed cost is partial and cost trends and comparisons
  are unavailable until provenance, currency, and purchase dates are verified.
- **Most-bought material:** greatest count of approved, dated purchase requests
  per material type (`approvedRequestCount`), not greatest physical quantity. This avoids comparing
  kilograms with litres. Ties use ascending material type ObjectId. The result
  is partial because request dates and completed purchases are not verified.
- **Waste:** `100 * sum(quantityWasted) / sum(quantityUsed + quantityWasted)`
  from dated `buildingMaterial.updateRecord` entries. Units come from the
  referenced Building Management inventory type. Units must match exactly after
  trimming whitespace; no conversion or case folding is assumed. Incompatible
  units in the selected period make the metric unavailable. A zero denominator
  is undefined, not zero.
  Cumulative usage or waste exceeding the sum of valid dated updates makes
  all periods partial because the missing records cannot be dated.
- **Stock health:** per-material `stockAvailable / stockBought`, classified
  using the existing Material Insights thresholds on a ratio rounded to two
  decimal places: critical at or below 0.2, low above 0.2 through 0.4, healthy
  above 0.4. The value is a count by status
  plus an unknown count, not a sum of quantities. Zero available is unknown
  because it cannot be distinguished from the schema default. Results are
  partial: counters may contain unapproved requests or incomplete values.
  Reorder alerts are explicitly unavailable: these thresholds are classifications,
  not project-specific reorder levels.
- **Members:** the existing `project.members.length` snapshot; no membership
  history is inferred.
- **Equipment cost:** unavailable. Equipment purchase records have no price
  or quantity; the existing aggregate labeled equipment actually uses tools.
- **Rentals:** unavailable. The separate tool/equipment models have rental
  dates and purchase status but no reliable returned/active lifecycle state;
  the inventory discriminator also supplies dummy rental defaults. A due date
  alone cannot establish that an item is currently rented or safely returned.

## Trends and comparisons

Hours and compatible-unit waste provide 7-, 30-, and 90-day
arrays of `{ date, value, complete }`, ending on the inclusive report end
date. A missing day is `null`, never an assumed zero. A recorded zero is
retained where the calculation is defined. The current UTC day is incomplete.
Incomplete or undated records make affected results partial; an undated record
can affect every period because its actual date is unknown. If the selected
metric is partial or unavailable, every bucket is marked incomplete and
comparisons are unavailable. A waste trend window with incompatible units has
null points and an explanation in `trend.unavailableReasons`; comparisons
also require compatible units across both comparison periods.

`wow` compares the last seven UTC days to the preceding seven; `mom` compares
the last 30 UTC days to the preceding 30 (rolling periods, not calendar months).
Both require recorded, complete data for every day in both periods. Percentage
change is `(current - previous) / previous * 100`; zero-to-zero is zero, while
a nonzero value against a zero baseline has a null percentage change. Waste
periods use the ratio of period totals, not an average of daily percentages.
There is no historical series for membership, stock, rentals, or ranking.

Before any HTTP integration, establish project-level authorization and improve
record provenance and rental lifecycle tracking. The frontend adapter validates
the partial/unknown metric contract. Do not rely on these partial indicators as
audited spending, completed purchases, or definitive stock/reorder information.

## Smart-alert evaluation

`weeklyProjectSummaryKpiAlerts.js` exports pure per-metric/per-record functions.
`buildProjectKpiReport` attaches their results under the existing
`wastePercentage.alerts`, `rentals.alerts`, and `stockHealth.alerts` fields.
The synchronous snapshot is unchanged. The service does not expose a route or
read alert settings from the HTTP request.

An optional **third argument** to `buildProjectKpiReport` is an internal
`resolveAlertContext(projectId)` function, which may return a promise. Only
trusted server code may supply this function; it must obtain policy and evidence
from an authoritative source, never forward client-supplied thresholds, records,
verification flags, or completeness claims. A raw object is rejected. This
function is a trust boundary, not proof that its source or claims are valid.
Without it, all three alerts are unavailable. The unregistered controller supplies
no such resolver, even if a request includes alert-related parameters.

The resolver returns an object scoped to the report project:

```js
{
  projectId: 'the-report-project-id',
  waste: { targetPercentage: 10 },
  rentals: { complete: true, warningHours: 72, asOf: '2024-05-01T12:00:00Z', records: [] },
  stock: { complete: true, records: [] },
}
```

The values above illustrate the input shape only; they are not defaults or
approved policy. Rental records additionally require a matching `projectId`.
Each stock record is `{ stock, reorder }`; both objects require matching report
project IDs and matching material IDs and units. The resolver must attest that
the nonempty record set covers the entire project before a project-wide alert
can be evaluated. Empty, incomplete, unverified or cross-project sets yield
`UNAVAILABLE`; an unknown record never creates a healthy project result. When
an unknown record accompanies a verified warning, the unavailable explanation
also identifies the known warning. Otherwise the highest verified severity is
returned. Rental explanations include the supplied UTC evaluation time; stock
and rental alerts are current checks, not historical reporting-period values.
The resolver must only mark inputs verified when authoritative evidence supports
the claims. These normalized inputs are not inferred from existing schemas.

Every result has `{ availability, severity, explanation, unavailableReason }`.
An evaluated result has `availability: 'AVAILABLE'`, an `explanation`, a null
`unavailableReason`, and severity `normal`, `warning`, or `critical`, matching
the card's severity vocabulary. An unevaluable result has availability
`UNAVAILABLE`, null severity and explanation, and a nonempty
`unavailableReason`. `normal` means only that this particular verified check
did not trigger; it does not establish overall project health. The frontend
adapter validates this result shape, recognizes unavailable alert notices, and
maps evaluated `normal`, `warning`, and `critical` severities. The UI displays
a severity only when alert availability is `AVAILABLE`; this does not make an
alert available without trusted inputs or an HTTP route.

- `evaluateWasteAlert(metric, { targetPercentage })` accepts the service's
  `PERIOD_COMPARABLE` waste metric with a numeric percentage and unit `%`.
  The explicit target must be finite and between 0 and 100. A value strictly
  above it produces `warning`; equal or below produces `normal`. Partial,
  incompatible, missing or unavailable data cannot trigger a confident result.
- `evaluateRentalAlert(rental, { warningHours, asOf })` checks one normalized
  rental record, not a project-wide rental collection. `rental.availability`
  must be `AVAILABLE`, `statusVerified` must be true, and `status` must be
  `ACTIVE` or `RETURNED`; active records also require `dueDateVerified: true`
  and `dueAt`. `asOf` and `dueAt` must be valid Date objects or ISO timestamps
  with seconds and an explicit timezone; date-only and local timestamps are
  rejected. The nonnegative warning window is required, with no default; its
  millisecond value must be finite and at most `Number.MAX_SAFE_INTEGER`.
  An active rental strictly past its due time is `critical`; from the exact due
  time through the inclusive warning-window boundary it is `warning`. A verified
  returned rental is `normal` for this check, not an active rental.
- `evaluateStockAlert(stock, reorder)` checks one material, not aggregate stock
  health. Both objects require `availability: 'AVAILABLE'`, `verified: true`,
  `projectId`, `materialId`, `unit`, and a finite nonnegative numeric `value`.
  Project and material IDs must match exactly; units must match exactly after
  whitespace trimming. Stock at or below the verified reorder value is a
  `warning`; stock above it is `normal`. No stock ratio is used as a reorder
  threshold.

The normalized rental statuses and verification flags are caller attestations,
not fields established by existing Building Management rental schemas. Existing
stock counters can be defaulted and there is no authoritative project/material
reorder level. Therefore the current rental and stock data must remain
unavailable; do not set these verification flags merely because a value exists.
Waste evaluation is possible only for a complete compatible existing metric
and an explicitly approved target. No target, warning window, or reorder level
is configured by this module.
