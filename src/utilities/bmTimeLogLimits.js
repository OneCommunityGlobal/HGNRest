// The longest a single BM time log session counts for. A timer left running past this is
// treated as auto-stopped, so a forgotten timer doesn't add weeks to labor hours.
const MAX_SESSION_HOURS = 12;
const MAX_SESSION_MS = MAX_SESSION_HOURS * 60 * 60 * 1000;

/** Caps a session total (ms) at the maximum session length. */
function capSessionTotal(totalMs) {
  const total = Number.isFinite(totalMs) ? totalMs : 0;
  return { totalElapsedTime: Math.min(total, MAX_SESSION_MS), capped: total > MAX_SESSION_MS };
}

module.exports = { MAX_SESSION_HOURS, MAX_SESSION_MS, capSessionTotal };
