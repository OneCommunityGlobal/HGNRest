// v1.0.0
const DAY = 86400000;
const validNumber = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function elapsedDays(profile, { start, end, finish, completed }, now) {
  if (completed) return Number.isFinite(finish) ? Math.max(0, (finish - start) / DAY) : null;
  if (validNumber(profile.actualTimeElapsed)) return profile.actualTimeElapsed;
  if (profile.status === 'active' || now.getTime() <= end) {
    return Math.max(0, (now.getTime() - start) / DAY);
  }
  return null;
}

function costOverrun(profile, { finish, completed }, ratio) {
  const spend = profile.currentCostIncurred;
  const budget = profile.initialCostEstimate;
  if (!validNumber(spend) || !validNumber(budget) || budget <= 0) return null;
  if (completed && Number.isFinite(finish)) return (spend / budget - 1) * 100;
  if (ratio > 0) return (spend / Math.min(ratio, 1) / budget - 1) * 100;
  return null;
}

function calculateRiskMetrics(profile, now = new Date()) {
  const dates = {
    start: new Date(profile.startDate).getTime(),
    end: new Date(profile.endDate).getTime(),
    finish: profile.completedAt ? new Date(profile.completedAt).getTime() : Number.NaN,
    completed: profile.status === 'completed',
  };
  const planned = profile.plannedTime ?? (dates.end - dates.start) / DAY;
  const elapsed = elapsedDays(profile, dates, now);
  const validSchedule =
    Number.isFinite(dates.start) &&
    dates.end > dates.start &&
    Number.isFinite(planned) &&
    planned > 0;
  const ratio = validSchedule && elapsed !== null ? elapsed / planned : null;
  const cost = costOverrun(profile, dates, ratio);
  return {
    predictedCostOverrun: Number.isFinite(cost) ? Number(cost.toFixed(2)) : null,
    // Preserve the API's duration ratio: 100 is on time, 120 means 20% late.
    predictedTimeDelay: ratio === null ? null : Number((ratio * 100).toFixed(2)),
  };
}

module.exports = { calculateRiskMetrics };
