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

Before any HTTP integration, establish project-level authorization, define the
frontend contract for partial/unknown data, and improve record provenance and
rental lifecycle tracking. Do not rely on these partial indicators as audited
spending, completed purchases, or definitive stock/reorder information.
