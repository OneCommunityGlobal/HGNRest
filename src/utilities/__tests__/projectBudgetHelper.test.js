jest.mock('../../models/bmdashboard/projectBudget', () => ({ findOne: jest.fn() }));

const ProjectBudget = require('../../models/bmdashboard/projectBudget');
const { budgetInEffect, getProjectBudget } = require('../projectBudgetHelper');

const PROJECT_ID = '507f1f77bcf86cd799439011';

const version = (labor, effectiveDate) => ({
  categories: { labor, materials: 0, equipment: 0 },
  effectiveDate: new Date(effectiveDate),
});

const laborOn = (budget, day) => budgetInEffect(budget, day)?.categories.labor ?? null;

// The Dec 1 budget was saved last, after the one for Dec 15
const makeBudget = () => ({
  ...version(110000, '2026-12-01'),
  history: [version(120000, '2026-12-15'), version(100000, '2026-11-01')],
});

describe('projectBudgetHelper', () => {
  afterEach(() => jest.useRealTimers());

  describe('budgetInEffect', () => {
    it.each([
      ['before the first budget', '2026-10-31', null],
      ['on the first effective date', '2026-11-01', 100000],
      ['the day before the second budget', '2026-11-30', 100000],
      ['on the second effective date', '2026-12-01', 110000],
      ['the day before the third budget', '2026-12-14', 110000],
      ['on the third effective date', '2026-12-15', 120000],
      ['long after the last change', '2027-06-30', 120000],
    ])('picks the budget by effective date %s', (_label, day, expected) => {
      expect(laborOn(makeBudget(), day)).toBe(expected);
    });

    it('uses the newest save when versions share an effective date', () => {
      const corrected = {
        ...version(95000, '2026-11-01'),
        history: [version(90000, '2026-11-01'), version(100000, '2026-11-01')],
      };
      expect(laborOn(corrected, '2026-11-20')).toBe(95000);

      const laterBudgetOnTop = { ...version(120000, '2026-12-15'), history: corrected.history };
      expect(laborOn(laterBudgetOnTop, '2026-11-20')).toBe(90000);
    });

    it('returns null when there is no budget or the only one starts later', () => {
      expect(budgetInEffect(null, '2026-12-01')).toBeNull();
      expect(budgetInEffect(version(100000, '2026-12-15'), '2026-12-14')).toBeNull();
    });

    it('skips versions without an effective date', () => {
      const undated = [{ ...version(1, 0), effectiveDate: null }, { categories: { labor: 2 } }];
      const budget = { ...version(100000, '2026-11-01'), history: undated };
      expect(laborOn(budget, '2026-10-31')).toBeNull();
      expect(laborOn(budget, '2026-11-01')).toBe(100000);
    });

    it('counts an effective date saved with a time for that whole UTC day', () => {
      const withTime = version(100000, '2026-12-15T18:30:00Z');
      expect(laborOn(withTime, '2026-12-15')).toBe(100000);

      const savedAgain = { ...version(95000, '2026-12-15'), history: [withTime] };
      expect(laborOn(savedAgain, '2026-12-15')).toBe(95000);
    });

    it('switches to the next budget at midnight UTC when no day is given', () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-14T23:59:59.999Z'));
      expect(laborOn(makeBudget())).toBe(110000);

      jest.setSystemTime(new Date('2026-12-15T00:00:00.000Z'));
      expect(laborOn(makeBudget())).toBe(120000);
    });

    it.each([undefined, null, ''])('treats %p as today', (day) => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-05T12:00:00Z'));
      expect(laborOn(makeBudget(), day)).toBe(110000);
    });

    it('does not reorder the saved versions', () => {
      const budget = makeBudget();
      budgetInEffect(budget, '2026-12-31');
      expect(budget).toEqual(makeBudget());
    });
  });

  describe('getProjectBudget', () => {
    beforeEach(() => jest.clearAllMocks());

    it("returns the project's budget for the given day", async () => {
      ProjectBudget.findOne.mockReturnValue({ lean: () => Promise.resolve(makeBudget()) });

      const budget = await getProjectBudget(PROJECT_ID, '2026-11-15');

      expect(ProjectBudget.findOne).toHaveBeenCalledWith({ projectId: PROJECT_ID });
      expect(budget.categories.labor).toBe(100000);
    });

    it('returns null for a project without a budget', async () => {
      ProjectBudget.findOne.mockReturnValue({ lean: () => Promise.resolve(null) });
      expect(await getProjectBudget(PROJECT_ID)).toBeNull();
    });

    it('returns null for an invalid id without a query', async () => {
      expect(await getProjectBudget('not-an-id', '2026-11-15')).toBeNull();
      expect(ProjectBudget.findOne).not.toHaveBeenCalled();
    });
  });
});
