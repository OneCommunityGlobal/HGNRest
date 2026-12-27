jest.mock('../../../models/jobAnalytics/hoursPledged', () => {
  const HoursPledged = jest.fn();
  HoursPledged.find = jest.fn();
  return HoursPledged;
});

const HoursPledged = require('../../../models/jobAnalytics/hoursPledged');
const { getHoursPledged, addHoursPledged } = require('../hoursPledgedController')();

const createRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('hoursPledgedController', () => {
  let consoleErrorSpy;
  let saveMock;

  beforeEach(() => {
    jest.clearAllMocks();
    saveMock = jest.fn().mockResolvedValue();
    // Works with `new HoursPledged(data)`
    HoursPledged.mockImplementation(function (data) {
      Object.assign(this, data);
      this.save = saveMock;
    });
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  describe('getHoursPledged', () => {
    const mockFind = (value) => {
      const sort = jest.fn().mockResolvedValue(value);
      HoursPledged.find.mockReturnValue({ sort });
      return sort;
    };

    it('returns 200 with all data sorted by pledge_date when no filters are given', async () => {
      const data = [{ role: 'Developer', hrsPerRole: 10 }];
      const sort = mockFind(data);
      const res = createRes();

      await getHoursPledged({ query: {} }, res);

      expect(HoursPledged.find).toHaveBeenCalledWith({});
      expect(sort).toHaveBeenCalledWith({ pledge_date: 1 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(data);
    });

    it('filters by startDate and endDate together', async () => {
      mockFind([]);
      const res = createRes();

      await getHoursPledged({ query: { startDate: '2026-01-01', endDate: '2026-06-30' } }, res);

      expect(HoursPledged.find).toHaveBeenCalledWith({
        pledge_date: { $gte: new Date('2026-01-01'), $lte: new Date('2026-06-30') },
      });
    });

    it('filters by startDate only', async () => {
      mockFind([]);
      const res = createRes();

      await getHoursPledged({ query: { startDate: '2026-01-01' } }, res);

      expect(HoursPledged.find).toHaveBeenCalledWith({
        pledge_date: { $gte: new Date('2026-01-01') },
      });
    });

    it('filters by endDate only', async () => {
      mockFind([]);
      const res = createRes();

      await getHoursPledged({ query: { endDate: '2026-06-30' } }, res);

      expect(HoursPledged.find).toHaveBeenCalledWith({
        pledge_date: { $lte: new Date('2026-06-30') },
      });
    });

    it('filters by a comma-separated list of roles', async () => {
      mockFind([]);
      const res = createRes();

      await getHoursPledged({ query: { roles: 'Developer,Designer' } }, res);

      expect(HoursPledged.find).toHaveBeenCalledWith({
        role: { $in: ['Developer', 'Designer'] },
      });
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 500 and logs the error when the query fails', async () => {
      const error = new Error('Database down');
      HoursPledged.find.mockReturnValue({ sort: jest.fn().mockRejectedValue(error) });
      const res = createRes();

      await getHoursPledged({ query: {} }, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error fetching hours pledged data:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error' });
    });
  });

  describe('addHoursPledged', () => {
    const validBody = { role: 'Developer', pledge_date: '2026-12-01', hrsPerRole: 10 };

    it('creates the entry and returns 201 with it', async () => {
      const res = createRes();

      await addHoursPledged({ body: validBody }, res);

      expect(HoursPledged).toHaveBeenCalledWith({
        role: 'Developer',
        pledge_date: new Date('2026-12-01'),
        hrsPerRole: 10,
      });
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Data added successfully',
        data: expect.objectContaining({ role: 'Developer', hrsPerRole: 10 }),
      });
    });

    it('accepts hrsPerRole of 0', async () => {
      const res = createRes();

      await addHoursPledged({ body: { ...validBody, hrsPerRole: 0 } }, res);

      expect(res.status).toHaveBeenCalledWith(201);
    });

    it.each(['role', 'pledge_date', 'hrsPerRole'])(
      'returns 400 when %s is missing',
      async (field) => {
        const res = createRes();
        const body = { ...validBody };
        delete body[field];

        await addHoursPledged({ body }, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({ error: 'Missing required fields' });
        expect(HoursPledged).not.toHaveBeenCalled();
      },
    );

    it('returns 500 and logs the error when saving fails', async () => {
      const error = new Error('Database down');
      saveMock.mockRejectedValue(error);
      const res = createRes();

      await addHoursPledged({ body: validBody }, res);

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error adding hours pledged data:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error' });
    });
  });
});
