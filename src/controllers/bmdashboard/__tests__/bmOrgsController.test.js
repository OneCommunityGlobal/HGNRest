jest.mock('../../../models/bmdashboard/orgLocation', () => ({
  find: jest.fn(),
  findOne: jest.fn(),
}));

const Organizations = require('../../../models/bmdashboard/orgLocation');
const bmOrgsController = require('../bmOrgsController');

// getOrgById does not return its promise, so wait for the .then() handler to run
const flushPromises = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const org = {
  orgId: 'org1',
  name: 'Org One',
  location: { coordinates: [-80.84, 35.22] },
  status: 'active',
  startDate: new Date('2026-01-15'),
  country: 'USA',
};

describe('bmOrgsController', () => {
  let controller;
  let res;
  let consoleErrorSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = bmOrgsController();
    res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  describe('getAllOrgs', () => {
    // find(...).select(...).lean().exec() resolves to the orgs
    const mockFind = (result) => {
      const chain = {
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(result),
      };
      Organizations.find.mockReturnValue(chain);
      return chain;
    };

    const callWith = (query) => controller.getAllOrgs({ query }, res);

    it('queries all orgs with the selected fields when no dates are given', async () => {
      const chain = mockFind([]);

      await callWith({});

      expect(Organizations.find).toHaveBeenCalledWith({});
      expect(chain.select).toHaveBeenCalledWith('orgId name location status startDate country');
      expect(chain.lean).toHaveBeenCalled();
    });

    it('filters by startDate only', async () => {
      mockFind([]);

      await callWith({ startDate: '2026-01-01' });

      expect(Organizations.find).toHaveBeenCalledWith({
        startDate: { $gte: new Date('2026-01-01') },
      });
    });

    it('filters by endDate only', async () => {
      mockFind([]);

      await callWith({ endDate: '2026-12-31' });

      expect(Organizations.find).toHaveBeenCalledWith({
        endDate: { $lte: new Date('2026-12-31') },
      });
    });

    it('filters by both startDate and endDate', async () => {
      mockFind([]);

      await callWith({ startDate: '2026-01-01', endDate: '2026-12-31' });

      expect(Organizations.find).toHaveBeenCalledWith({
        startDate: { $gte: new Date('2026-01-01') },
        endDate: { $lte: new Date('2026-12-31') },
      });
    });

    it('returns 200 with orgs mapped to latitude and longitude', async () => {
      mockFind([org]);

      await callWith({});

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        count: 1,
        data: [
          {
            orgId: 'org1',
            name: 'Org One',
            latitude: 35.22,
            longitude: -80.84,
            status: 'active',
            startDate: org.startDate,
            country: 'USA',
          },
        ],
      });
    });

    it('skips orgs without a valid [longitude, latitude] location', async () => {
      mockFind([
        org,
        { ...org, orgId: 'noLocation', location: undefined },
        { ...org, orgId: 'noCoordinates', location: {} },
        { ...org, orgId: 'oneCoordinate', location: { coordinates: [10] } },
      ]);

      await callWith({});

      const response = res.json.mock.calls[0][0];
      expect(response.count).toBe(1);
      expect(response.data.map((o) => o.orgId)).toEqual(['org1']);
    });

    it('returns 500 and logs the error when the query fails', async () => {
      const chain = mockFind([]);
      const error = new Error('Database down');
      chain.exec.mockRejectedValue(error);

      await callWith({});

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error in getAllOrgs:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Server error Database down',
      });
    });
  });

  describe('getOrgById', () => {
    // findOne(...).select(...) resolves to the org
    const mockFindOne = (result) => {
      const select = jest.fn().mockReturnValue(Promise.resolve(result));
      Organizations.findOne.mockReturnValue({ select });
      return select;
    };

    const callWith = async (id) => {
      await controller.getOrgById({ params: { id } }, res);
      await flushPromises();
    };

    it('looks up the org by orgId with the selected fields', async () => {
      const select = mockFindOne(org);

      await callWith('org1');

      expect(Organizations.findOne).toHaveBeenCalledWith({ orgId: 'org1' });
      expect(select).toHaveBeenCalledWith('orgId name location status startDate');
    });

    it('returns 200 with the org mapped to latitude and longitude', async () => {
      mockFindOne(org);

      await callWith('org1');

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: {
          orgId: 'org1',
          name: 'Org One',
          latitude: 35.22,
          longitude: -80.84,
          status: 'active',
          startDate: org.startDate,
        },
      });
    });

    it('returns 404 when the org is not found', async () => {
      mockFindOne(null);

      await callWith('missing');

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Organization not found',
      });
    });

    it('returns 500 and logs the error when the lookup throws', async () => {
      const error = new Error('Database down');
      Organizations.findOne.mockImplementation(() => {
        throw error;
      });

      await callWith('org1');

      expect(consoleErrorSpy).toHaveBeenCalledWith('Error in getOrgById:', error);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'Server error Database down',
      });
    });
  });
});
