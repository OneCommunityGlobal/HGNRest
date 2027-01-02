// Shared helpers for HGN standup call availability.
// Mirrors src/utils/hgnAvailability.js in the frontend: calls run Mon/Tue/Wed,
// in fixed one-hour Pacific Time slots from 5-6AM to 7-8PM.

const CALL_DAYS = ['Monday', 'Tuesday', 'Wednesday'];

// Upper bound for the free-text team notes on the HGN Skills Summary dashboard.
const TEAM_NOTES_MAX_LENGTH = 2000;

const FIRST_SLOT_HOUR = 5; // 5AM
const LAST_SLOT_HOUR = 19; // 7PM (the 7PM-8PM slot)
const HOURS_PER_PERIOD = 12;

const toHour24 = (hour, period) => {
  const base = Number(hour) % HOURS_PER_PERIOD;
  return String(period).toUpperCase() === 'PM' ? base + HOURS_PER_PERIOD : base;
};

const toHourLabel = (hour24) => {
  const period = hour24 >= HOURS_PER_PERIOD ? 'PM' : 'AM';
  const hour12 = hour24 % HOURS_PER_PERIOD || HOURS_PER_PERIOD;
  return `${hour12}${period}`;
};

const slotFromStartHour = (hour24) => `${toHourLabel(hour24)}-${toHourLabel(hour24 + 1)}`;

// Canonical slot strings, e.g. '5AM-6AM' ... '7PM-8PM' (no padding, no spaces).
const CALL_SLOTS = Array.from({ length: LAST_SLOT_HOUR - FIRST_SLOT_HOUR + 1 }, (_, i) =>
  slotFromStartHour(FIRST_SLOT_HOUR + i),
);

const SLOT_PATTERN = /^(\d{1,2})(AM|PM)-(\d{1,2})(AM|PM)$/i;

// ' 5AM- 6AM' / '5am - 6am' / '5AM-6AM' -> '5AM-6AM'; anything else -> null.
const normalizeSlot = (value) => {
  if (typeof value !== 'string') return null;
  const match = SLOT_PATTERN.exec(value.replace(/\s+/g, ''));
  if (!match) return null;
  const [, startHour, startPeriod] = match;
  const slot = slotFromStartHour(toHour24(startHour, startPeriod));
  const normalizedInput = value.replace(/\s+/g, '').toUpperCase();
  return slot === normalizedInput && CALL_SLOTS.includes(slot) ? slot : null;
};

// Legacy call times were saved as { day, startTime: 'HH:MM', endTime: 'HH:MM', timezone }.
// Convert them when they line up with exactly one slot; otherwise treat them as unassigned.
const legacyToSlot = ({ startTime, endTime } = {}) => {
  const parse = (time) => {
    const match = typeof time === 'string' && /^(\d{2}):(\d{2})$/.exec(time);
    return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
  };
  const start = parse(startTime);
  const end = parse(endTime);
  if (!start || !end || start.minute !== 0 || end.minute !== 0) return null;
  if (end.hour !== start.hour + 1) return null;
  if (start.hour < FIRST_SLOT_HOUR || start.hour > LAST_SLOT_HOUR) return null;
  return slotFromStartHour(start.hour);
};

// Returns { day, slot } for a valid stored call time, or null.
const normalizeCallTime = (callTime) => {
  if (!callTime || typeof callTime !== 'object') return null;
  const { day } = callTime;
  if (!CALL_DAYS.includes(day)) return null;
  const slot = normalizeSlot(callTime.slot) || legacyToSlot(callTime);
  return slot ? { day, slot } : null;
};

module.exports = {
  CALL_DAYS,
  TEAM_NOTES_MAX_LENGTH,
  CALL_SLOTS,
  normalizeSlot,
  normalizeCallTime,
};
