jest.mock('../../models/mostWastedModel', () => Object.assign(jest.fn(), { find: jest.fn() }));

const WastedMaterial = require('../../models/mostWastedModel');
const {
  createWastedMaterial,
  getWastedMaterial,
  getWastedMaterialByDate,
  getWastedMaterialByProject,
} = require('../mostWastedController 2');

const entry = {
  projectId: 'P42',
  projectName: 'Workshop',
  material: 'Wood',
  wastagePercentage: 2.5,
  date: '2026-01-10',
};
const dates = { startDate: '2026-01-01', endDate: '2026-01-31' };
const project = { projectIdBody: 'p42' };

describe('mostWastedController 2', () => {
  let res;

  beforeEach(() => {
    jest.resetAllMocks();
    res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  });

  function expectResponse(status, body) {
    expect(res.status).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(res.json).toHaveBeenCalledWith(body);
  }

  describe('createWastedMaterial', () => {
    it('saves a positive fractional percentage and returns the saved document', async () => {
      const document = { ...entry, save: jest.fn().mockResolvedValue(undefined) };
      WastedMaterial.mockReturnValue(document);

      await createWastedMaterial({ body: entry }, res);

      expect(WastedMaterial).toHaveBeenCalledWith(entry);
      expect(document.save).toHaveBeenCalledTimes(1);
      expectResponse(201, {
        success: true,
        data: document,
        message: 'Wasted Material entry added successfully',
      });
    });

    it.each(Object.keys(entry))('rejects a missing %s', async (field) => {
      const body = { ...entry };
      delete body[field];
      await createWastedMaterial({ body }, res);

      expectResponse(400, { success: false, message: 'Please provide all fields' });
      expect(WastedMaterial).not.toHaveBeenCalled();
    });

    it('treats numeric zero as a missing field', async () => {
      await createWastedMaterial({ body: { ...entry, wastagePercentage: 0 } }, res);
      expectResponse(400, { success: false, message: 'Please provide all fields' });
      expect(WastedMaterial).not.toHaveBeenCalled();
    });

    it.each(['0', -1, 'abc'])('rejects percentage %p', async (wastagePercentage) => {
      await createWastedMaterial({ body: { ...entry, wastagePercentage } }, res);
      expectResponse(400, {
        success: false,
        message: 'Waste percentage cannot be less than or 0!',
      });
      expect(WastedMaterial).not.toHaveBeenCalled();
    });

    it('returns a generic error when saving fails', async () => {
      WastedMaterial.mockReturnValue({
        save: jest.fn().mockRejectedValue(new Error('save failed')),
      });
      await createWastedMaterial({ body: entry }, res);
      expectResponse(500, { success: false, message: 'Server Error' });
    });
  });

  describe.each([
    ['all records', getWastedMaterial, {}, {}],
    [
      'inclusive date range',
      getWastedMaterialByDate,
      dates,
      { date: { $gte: new Date(dates.startDate), $lte: new Date(dates.endDate) } },
    ],
    [
      'case-insensitive project ID',
      getWastedMaterialByProject,
      project,
      { projectId: { $regex: 'p42', $options: 'i' } },
    ],
  ])('%s', (label, handler, query, filter) => {
    it.each([[[entry]], [[]]])('returns the matching records %j', async (records) => {
      WastedMaterial.find.mockResolvedValue(records);
      await handler({ query }, res);
      expect(WastedMaterial.find).toHaveBeenCalledWith(filter);
      expectResponse(200, { success: true, data: records });
    });

    it('returns a generic error when the query fails', async () => {
      WastedMaterial.find.mockRejectedValue(new Error('query failed'));
      await handler({ query }, res);
      expectResponse(500, { success: false, message: 'Server Error' });
    });
  });

  const dateError = 'Both startdate and enddate are required';
  describe.each([
    ['startDate', getWastedMaterialByDate, { endDate: dates.endDate }, dateError],
    ['endDate', getWastedMaterialByDate, { startDate: dates.startDate }, dateError],
    ['projectIdBody', getWastedMaterialByProject, {}, 'Project Name not provided'],
  ])('missing %s', (field, handler, query, message) => {
    it('reports the missing parameter', async () => {
      await handler({ query }, res);
      expect(res.status).toHaveBeenNthCalledWith(1, 500);
      expect(res.json).toHaveBeenNthCalledWith(1, { success: false, message });
    });

    // Remove .failing once both handlers return after sending validation errors.
    it.failing('stops before querying or sending a second response', async () => {
      await handler({ query }, res);
      expect(WastedMaterial.find).not.toHaveBeenCalled();
      expectResponse(500, { success: false, message });
    });
  });
});
