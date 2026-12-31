const moment = require('moment');

jest.mock('../../startup/logger', () => ({
  logInfo: jest.fn(),
  logException: jest.fn(),
}));

jest.mock('../../models/timer', () => ({
  findOne: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  findOneAndUpdate: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../models/timelogTracking', () => ({
  create: jest.fn().mockResolvedValue(undefined),
}));

const { getClient, handleMessage, action, MAX_HOURS, MIN_MINS } = require('./clientsHandler');

const USER_ID = 'user-1';
const FIVE_HOURS_MS = MAX_HOURS * 60 * 60 * 1000;

const makeClient = (overrides = {}) => ({
  userId: USER_ID,
  startAt: new Date(),
  time: 900000,
  goal: 900000,
  initialGoal: 900000,
  chiming: false,
  paused: false,
  forcedPause: false,
  started: false,
  ...overrides,
});

// Pre-seeding the clients Map means getClient() returns this object directly
// without touching the (mocked) Timer model at all.
const makeClients = (overrides = {}) => {
  const clients = new Map();
  clients.set(USER_ID, makeClient(overrides));
  return clients;
};

describe('clientsHandler ADD_TO_GOAL / REMOVE_FROM_GOAL baseline sync (bug #4)', () => {
  it('idle: adding goal up to the 5h cap raises the baseline, so Reset keeps it after a session', async () => {
    const clients = makeClients();

    // Idle, same as the always-visible header +/- buttons: +15min repeatedly up
    // to (and past) the 5h cap.
    for (let i = 0; i < 25; i += 1) {
      await handleMessage({ action: action.ADD_GOAL, value: 15 * 60 * 1000 }, clients, USER_ID);
    }
    expect(clients.get(USER_ID).goal).toBe(FIVE_HOURS_MS);
    expect(clients.get(USER_ID).initialGoal).toBe(FIVE_HOURS_MS);

    // Start and stop (logging), leaving some time used - mirrors "logged a minute".
    await handleMessage({ action: action.START_TIMER }, clients, USER_ID);
    await handleMessage({ action: action.STOP_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).started).toBe(false);

    // Reset should land back on the 5h baseline, not whatever time was left.
    await handleMessage({ action: action.CLEAR_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).goal).toBe(FIVE_HOURS_MS);
  });

  it('started: adding goal only extends the session; Reset still returns to the pre-session baseline', async () => {
    const THIRTY_MIN_MS = 30 * 60 * 1000;
    const clients = makeClients({
      time: THIRTY_MIN_MS,
      goal: THIRTY_MIN_MS,
      initialGoal: THIRTY_MIN_MS,
    });

    await handleMessage({ action: action.START_TIMER }, clients, USER_ID);
    await handleMessage({ action: action.ADD_GOAL, value: 15 * 60 * 1000 }, clients, USER_ID); // +15 min mid-session

    expect(clients.get(USER_ID).goal).toBe(THIRTY_MIN_MS + 15 * 60 * 1000);
    expect(clients.get(USER_ID).initialGoal).toBe(THIRTY_MIN_MS); // unchanged - still the baseline

    await handleMessage({ action: action.CLEAR_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).goal).toBe(THIRTY_MIN_MS); // abandons the mid-session extension
  });

  it('idle: removing goal below MIN_MINS is a no-op and does not touch the baseline', async () => {
    const oneMinute = 60 * 1000;
    const clients = makeClients({ time: oneMinute, goal: oneMinute, initialGoal: oneMinute });

    // Removing a full minute from a 1-minute goal would drop it below MIN_MINS.
    await handleMessage({ action: action.REMOVE_GOAL, value: oneMinute }, clients, USER_ID);

    expect(MIN_MINS).toBeGreaterThan(0);
    expect(clients.get(USER_ID).goal).toBe(oneMinute);
    expect(clients.get(USER_ID).initialGoal).toBe(oneMinute);
  });

  it('idle: removing goal reduces goal/time and keeps the baseline in sync', async () => {
    const THIRTY_MIN_MS = 30 * 60 * 1000;
    const FIFTEEN_MIN_MS = 15 * 60 * 1000;
    const clients = makeClients({
      time: THIRTY_MIN_MS,
      goal: THIRTY_MIN_MS,
      initialGoal: THIRTY_MIN_MS,
    });

    await handleMessage({ action: action.REMOVE_GOAL, value: FIFTEEN_MIN_MS }, clients, USER_ID);

    expect(clients.get(USER_ID).goal).toBe(FIFTEEN_MIN_MS);
    expect(clients.get(USER_ID).time).toBe(FIFTEEN_MIN_MS);
    expect(clients.get(USER_ID).initialGoal).toBe(FIFTEEN_MIN_MS);
  });
});

describe('clientsHandler ADD_TO_GOAL / REMOVE_FROM_GOAL only move the baseline when fresh', () => {
  it("idle after a partial log (goal diverged from the baseline): +15 only adjusts the leftover, Reset still returns to the original 31 min goal (Sripriya's case)", async () => {
    const THIRTY_ONE_MIN_MS = 31 * 60 * 1000;
    const FIFTEEN_MIN_MS = 15 * 60 * 1000;
    const clients = makeClients({
      started: true,
      startAt: new Date(Date.now() - 5 * 60 * 1000), // 5 min into the session
      time: THIRTY_ONE_MIN_MS,
      goal: THIRTY_ONE_MIN_MS,
      initialGoal: THIRTY_ONE_MIN_MS,
    });

    // Logging partway through leaves goal = time left, diverged from initialGoal,
    // while still idle (started: false) - this is the "leftover" state that used
    // to be mistaken for "fresh".
    await handleMessage({ action: action.STOP_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).started).toBe(false);
    expect(clients.get(USER_ID).goal).toBeLessThan(THIRTY_ONE_MIN_MS);
    expect(clients.get(USER_ID).goal).toBe(clients.get(USER_ID).time);
    expect(clients.get(USER_ID).initialGoal).toBe(THIRTY_ONE_MIN_MS);

    // Idle +/- after a partial log must only adjust the leftover, not drag the
    // baseline along with it.
    await handleMessage({ action: action.ADD_GOAL, value: FIFTEEN_MIN_MS }, clients, USER_ID);
    expect(clients.get(USER_ID).initialGoal).toBe(THIRTY_ONE_MIN_MS);

    await handleMessage({ action: action.CLEAR_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).goal).toBe(THIRTY_ONE_MIN_MS);
  });

  it("idle after logging 1h out of a 5h baseline: +15 only adjusts the leftover, Reset still returns to 5h (vidiyala99's case)", async () => {
    const ONE_HOUR_MS = 60 * 60 * 1000;
    const FIFTEEN_MIN_MS = 15 * 60 * 1000;
    const clients = makeClients({
      started: true,
      startAt: new Date(Date.now() - ONE_HOUR_MS),
      time: FIVE_HOURS_MS,
      goal: FIVE_HOURS_MS,
      initialGoal: FIVE_HOURS_MS,
    });

    await handleMessage({ action: action.STOP_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).goal).toBeLessThan(FIVE_HOURS_MS);
    expect(clients.get(USER_ID).initialGoal).toBe(FIVE_HOURS_MS);

    await handleMessage({ action: action.ADD_GOAL, value: FIFTEEN_MIN_MS }, clients, USER_ID);
    expect(clients.get(USER_ID).initialGoal).toBe(FIVE_HOURS_MS);

    await handleMessage({ action: action.CLEAR_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).goal).toBe(FIVE_HOURS_MS);
  });
});

describe('server-issued logging session keys', () => {
  it('keeps the key when paused and resumed, and rotates it for a new session or reset', async () => {
    const clients = makeClients();
    await handleMessage({ action: action.START_TIMER }, clients, USER_ID);
    const key = clients.get(USER_ID).loggingSessionId;
    expect(key).toMatch(/^[a-f\d-]{36}$/i);
    await handleMessage({ action: action.PAUSE_TIMER }, clients, USER_ID);
    await handleMessage({ action: action.START_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).loggingSessionId).toBe(key);
    await handleMessage({ action: action.STOP_TIMER, loggingSessionId: key }, clients, USER_ID);
    await handleMessage({ action: action.START_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).loggingSessionId).not.toBe(key);
    const nextKey = clients.get(USER_ID).loggingSessionId;
    await handleMessage({ action: action.CLEAR_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).loggingSessionId).not.toBe(nextKey);
  });

  it('rejects a delayed stop belonging to an earlier session without stopping the new one', async () => {
    const clients = makeClients({ started: true, loggingSessionId: 'new-session' });
    const result = await handleMessage(
      { action: action.STOP_TIMER, loggingSessionId: 'old-session', requestId: 'request' },
      clients,
      USER_ID,
    );
    expect(clients.get(USER_ID).started).toBe(true);
    expect(JSON.parse(result.timerResponse)).toMatchObject({
      started: true,
      stopRejected: true,
      requestId: 'request',
      loggingSessionId: 'new-session',
    });
    expect(result.timelogEvent).toBeNull();
  });

  it('preserves legacy stop behavior when no session key was supplied', async () => {
    const clients = makeClients({ started: true, loggingSessionId: 'session' });
    await handleMessage({ action: action.STOP_TIMER }, clients, USER_ID);
    expect(clients.get(USER_ID).started).toBe(false);
  });
});

describe('initializing server logging keys for existing timers', () => {
  const Timer = require('../../models/timer');
  it('initializes a legacy timer and shares the stored key on subsequent connections', async () => {
    const legacy = makeClient({ _id: 'timer-id' });
    const updated = { ...legacy, loggingSessionId: 'winner-key' };
    Timer.findOne.mockResolvedValueOnce(legacy);
    Timer.findOneAndUpdate.mockResolvedValueOnce(updated);
    const clients = new Map();
    expect((await getClient(clients, USER_ID)).loggingSessionId).toBe('winner-key');
    expect((await getClient(clients, USER_ID)).loggingSessionId).toBe('winner-key');
    expect(Timer.findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: 'timer-id', loggingSessionId: { $exists: false } },
      { $set: { loggingSessionId: expect.any(String) } },
      { new: true },
    );
  });
  it('reads the winner when another connection initializes the same legacy timer', async () => {
    Timer.findOne.mockResolvedValueOnce(makeClient({ _id: 'timer-id' }));
    Timer.findOneAndUpdate.mockResolvedValueOnce(null);
    Timer.findById.mockResolvedValueOnce(makeClient({ loggingSessionId: 'concurrent-winner' }));
    expect((await getClient(new Map(), USER_ID)).loggingSessionId).toBe('concurrent-winner');
  });
});

describe('clientsHandler ADD_TO_GOAL / REMOVE_FROM_GOAL resume when chiming (bug: "added time, it reset")', () => {
  // Reproduces the real "Time Complete!" modal-close sequence: the frontend (Timer.jsx)
  // sends START_CHIME false *before* the add-time request reaches the server, so by the
  // time ADD_GOAL/REMOVE_GOAL runs, client.chiming is already false. A fix that only
  // checked client.chiming would never fire here - this is exactly what the reviewer
  // caught: the earlier tests passed only because they injected chiming:true directly
  // and never exercised this ordering.
  const simulateModalCloseThenAddGoal = async (clients, addGoalMsg) => {
    await handleMessage({ action: action.START_CHIME, value: false }, clients, USER_ID);
    await handleMessage(addGoalMsg, clients, USER_ID);
  };

  it('adding goal after the modal-close START_CHIME(false) already cleared chiming still resumes the timer', async () => {
    const TWO_MIN_MS = 2 * 60 * 1000;
    const FIFTEEN_MIN_MS = 15 * 60 * 1000;
    const clients = makeClients({
      started: true,
      paused: true,
      chiming: true,
      startAt: moment.invalid(), // matches real pauseTimer() behavior at zero
      time: 0,
      goal: TWO_MIN_MS,
      initialGoal: TWO_MIN_MS,
    });

    await simulateModalCloseThenAddGoal(clients, {
      action: action.ADD_GOAL,
      value: FIFTEEN_MIN_MS,
    });

    const client = clients.get(USER_ID);
    expect(client.chiming).toBe(false);
    expect(client.paused).toBe(false);
    expect(Number(client.goal)).toBe(TWO_MIN_MS + FIFTEEN_MIN_MS);
    expect(Number(client.time)).toBe(FIFTEEN_MIN_MS); // was 0, so time == the added duration
    expect(moment(client.startAt).isValid()).toBe(true);
  });

  it('adding goal past the 5h cap after the modal-close START_CHIME(false) still resumes the timer', async () => {
    const clients = makeClients({
      started: true,
      paused: true,
      chiming: true,
      startAt: moment.invalid(),
      time: 0,
      goal: FIVE_HOURS_MS - 60000, // 1 minute short of the cap
      initialGoal: FIVE_HOURS_MS - 60000,
    });

    await simulateModalCloseThenAddGoal(clients, {
      action: action.ADD_GOAL,
      value: 30 * 60 * 1000, // way past the cap
    });

    const client = clients.get(USER_ID);
    expect(client.chiming).toBe(false);
    expect(client.paused).toBe(false);
    expect(Number(client.goal)).toBe(FIVE_HOURS_MS);
    expect(Number(client.time)).toBe(60000); // only the 1 minute of headroom was actually added
    expect(moment(client.startAt).isValid()).toBe(true);
  });

  it('adding goal while already at the 5h cap does NOT resume - there is no headroom left to add', async () => {
    // Reported live (bug: modal reappears, "have to add time at least twice to resume"):
    // once goal is already pinned at the cap, addGoal's cap branch computes
    // client.goal - oldGoal === 0, so time stays at 0. Un-pausing anyway would just
    // hit zero and re-chime a moment later - this is the fix the reviewer suggested.
    const clients = makeClients({
      started: true,
      paused: true,
      chiming: true,
      startAt: moment.invalid(),
      time: 0,
      goal: FIVE_HOURS_MS,
      initialGoal: FIVE_HOURS_MS,
    });

    await simulateModalCloseThenAddGoal(clients, {
      action: action.ADD_GOAL,
      value: 15 * 60 * 1000,
    });

    const client = clients.get(USER_ID);
    expect(client.paused).toBe(true); // no headroom was added, so stay paused
    expect(Number(client.goal)).toBe(FIVE_HOURS_MS); // unchanged - already at the cap
    expect(Number(client.time)).toBe(0);
    expect(moment(client.startAt).isValid()).toBe(false);
  });

  it('adding goal while deliberately paused mid-session (not chiming) does NOT auto-resume', async () => {
    const THIRTY_MIN_MS = 30 * 60 * 1000;
    const clients = makeClients({
      started: true,
      paused: true,
      chiming: false,
      startAt: moment.invalid(),
      time: THIRTY_MIN_MS,
      goal: THIRTY_MIN_MS,
      initialGoal: THIRTY_MIN_MS,
    });

    await handleMessage({ action: action.ADD_GOAL, value: 15 * 60 * 1000 }, clients, USER_ID);

    const client = clients.get(USER_ID);
    expect(client.paused).toBe(true); // still paused - the user chose that, don't surprise them
    expect(moment(client.startAt).isValid()).toBe(false);
    expect(Number(client.goal)).toBe(THIRTY_MIN_MS + 15 * 60 * 1000);
  });

  it('adding goal while actively running (not paused) keeps running, unaffected by the chiming fix', async () => {
    const THIRTY_MIN_MS = 30 * 60 * 1000;
    const clients = makeClients({
      started: true,
      paused: false,
      chiming: false,
      time: THIRTY_MIN_MS,
      goal: THIRTY_MIN_MS,
      initialGoal: THIRTY_MIN_MS,
    });
    const startAtBefore = clients.get(USER_ID).startAt;

    await handleMessage({ action: action.ADD_GOAL, value: 15 * 60 * 1000 }, clients, USER_ID);

    const client = clients.get(USER_ID);
    expect(client.paused).toBe(false);
    expect(client.startAt).toBe(startAtBefore); // untouched - still running from the original start
    expect(Number(client.goal)).toBe(THIRTY_MIN_MS + 15 * 60 * 1000);
  });
});

describe('clientsHandler requestId echo (needed for stale-tab resync before logging time)', () => {
  it('confirms resync and stop requests without losing split-session protection', async () => {
    const clients = makeClients({ started: true, loggingSessionId: 'current-session' });
    const resync = await handleMessage(
      { action: action.GET_TIMER, requestId: 'split-resync' },
      clients,
      USER_ID,
    );
    expect(JSON.parse(resync.timerResponse)).toMatchObject({
      requestId: 'split-resync',
      loggingSessionId: 'current-session',
      started: true,
    });

    const staleStop = await handleMessage(
      { action: action.STOP_TIMER, requestId: 'stale-stop', loggingSessionId: 'old-session' },
      clients,
      USER_ID,
    );
    expect(JSON.parse(staleStop.timerResponse)).toMatchObject({
      requestId: 'stale-stop',
      loggingSessionId: 'current-session',
      stopRejected: true,
      started: true,
    });

    const stop = await handleMessage(
      { action: action.STOP_TIMER, requestId: 'current-stop', loggingSessionId: 'current-session' },
      clients,
      USER_ID,
    );
    expect(JSON.parse(stop.timerResponse)).toMatchObject({
      requestId: 'current-stop',
      loggingSessionId: 'current-session',
      started: false,
    });
  });

  it('echoes requestId back for GET_TIMER, not just STOP_TIMER', async () => {
    const clients = makeClients({ started: true });

    const { timerResponse } = await handleMessage(
      { action: action.GET_TIMER, requestId: 'resync-123' },
      clients,
      USER_ID,
    );

    expect(JSON.parse(timerResponse).requestId).toBe('resync-123');
  });

  it('still echoes requestId for STOP_TIMER (existing behavior preserved)', async () => {
    const clients = makeClients({ started: true });

    const { timerResponse } = await handleMessage(
      { action: action.STOP_TIMER, requestId: 'stop-456' },
      clients,
      USER_ID,
    );

    expect(JSON.parse(timerResponse).requestId).toBe('stop-456');
  });

  it('a GET_TIMER resync after another tab already stopped the session reports started:false', async () => {
    const clients = makeClients({ started: true, paused: false });

    // Simulate "another tab" stopping the session first.
    await handleMessage({ action: action.STOP_TIMER }, clients, USER_ID);

    // The stale tab's own resync should see the real, already-stopped state.
    const { timerResponse } = await handleMessage(
      { action: action.GET_TIMER, requestId: 'resync-789' },
      clients,
      USER_ID,
    );
    const resynced = JSON.parse(timerResponse);
    expect(resynced.started).toBe(false);
    expect(resynced.requestId).toBe('resync-789');
  });
});
