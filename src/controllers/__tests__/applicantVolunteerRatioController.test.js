const mongoose = require('mongoose');
const ApplicantVolunteerRatio = require('../../models/applicantVolunteerRatio');
const applicantVolunteerRatioController = require('../applicantVolunteerRatioController');

const makeResponse = () => ({
  status: jest.fn().mockReturnThis(),
  send: jest.fn().mockReturnThis(),
});

const id = () => new mongoose.Types.ObjectId().toString();

const validBody = () => ({
  role: 'Software Developer',
  totalApplicants: 40,
  totalHired: 5,
  startDate: '2026-01-01',
  endDate: '2026-03-31',
});

// find(query).sort(...) resolves to rows, or rejects with an error
const mockFind = (result) => {
  const sort = jest.fn();
  if (result instanceof Error) sort.mockRejectedValue(result);
  else sort.mockResolvedValue(result);
  ApplicantVolunteerRatio.find.mockReturnValue({ sort });
  return sort;
};

const resolveSelf = function resolveSelf() {
  return Promise.resolve(this);
};

describe('applicantVolunteerRatioController', () => {
  let controller;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(ApplicantVolunteerRatio, 'find');
    jest.spyOn(ApplicantVolunteerRatio, 'findById');
    jest.spyOn(ApplicantVolunteerRatio, 'findOne');
    jest.spyOn(ApplicantVolunteerRatio, 'findByIdAndUpdate');
    jest.spyOn(ApplicantVolunteerRatio, 'findByIdAndDelete');
    controller = applicantVolunteerRatioController();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getAllApplicantVolunteerRatios', () => {
    it('returns every record, newest first, when no filters are given', async () => {
      const rows = [{ role: 'Designer' }, { role: 'Developer' }];
      const sort = mockFind(rows);
      const res = makeResponse();

      await controller.getAllApplicantVolunteerRatios({ query: {} }, res);

      expect(ApplicantVolunteerRatio.find).toHaveBeenCalledWith({});
      expect(sort).toHaveBeenCalledWith({ createdAt: -1 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(rows);
    });

    it('filters by a comma-separated list of roles, trimming spaces', async () => {
      mockFind([]);
      const res = makeResponse();

      await controller.getAllApplicantVolunteerRatios(
        { query: { roles: 'Developer, Designer ,QA' } },
        res,
      );

      expect(ApplicantVolunteerRatio.find).toHaveBeenCalledWith({
        role: { $in: ['Developer', 'Designer', 'QA'] },
      });
    });

    it('keeps records whose dates overlap the range when both dates are given', async () => {
      mockFind([]);
      const res = makeResponse();

      await controller.getAllApplicantVolunteerRatios(
        { query: { startDate: '2026-02-01', endDate: '2026-02-28' } },
        res,
      );

      expect(ApplicantVolunteerRatio.find).toHaveBeenCalledWith({
        $or: [
          {
            startDate: { $lte: new Date('2026-02-28') },
            endDate: { $gte: new Date('2026-02-01') },
          },
        ],
      });
    });

    it('keeps records that end on or after the start date when only startDate is given', async () => {
      mockFind([]);
      const res = makeResponse();

      await controller.getAllApplicantVolunteerRatios({ query: { startDate: '2026-02-01' } }, res);

      expect(ApplicantVolunteerRatio.find).toHaveBeenCalledWith({
        endDate: { $gte: new Date('2026-02-01') },
      });
    });

    it('keeps records that start on or before the end date when only endDate is given', async () => {
      mockFind([]);
      const res = makeResponse();

      await controller.getAllApplicantVolunteerRatios({ query: { endDate: '2026-02-28' } }, res);

      expect(ApplicantVolunteerRatio.find).toHaveBeenCalledWith({
        startDate: { $lte: new Date('2026-02-28') },
      });
    });

    it('combines the role and date filters', async () => {
      mockFind([]);
      const res = makeResponse();

      await controller.getAllApplicantVolunteerRatios(
        { query: { roles: 'QA', startDate: '2026-02-01' } },
        res,
      );

      expect(ApplicantVolunteerRatio.find).toHaveBeenCalledWith({
        role: { $in: ['QA'] },
        endDate: { $gte: new Date('2026-02-01') },
      });
    });

    it('returns 500 with a generic message when the lookup fails', async () => {
      mockFind(new Error('db down'));
      const res = makeResponse();

      await controller.getAllApplicantVolunteerRatios({ query: {} }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Failed to fetch applicant volunteer ratios',
      });
    });
  });

  describe('getApplicantVolunteerRatioById', () => {
    it('returns the record', async () => {
      const ratioId = id();
      const ratio = { _id: ratioId, role: 'Developer' };
      ApplicantVolunteerRatio.findById.mockResolvedValue(ratio);
      const res = makeResponse();

      await controller.getApplicantVolunteerRatioById({ params: { id: ratioId } }, res);

      expect(ApplicantVolunteerRatio.findById).toHaveBeenCalledWith(ratioId);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(ratio);
    });

    it('returns 404 when the record does not exist', async () => {
      ApplicantVolunteerRatio.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.getApplicantVolunteerRatioById({ params: { id: id() } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith({ error: 'Applicant volunteer ratio not found' });
    });

    it('returns 500 when the lookup fails', async () => {
      ApplicantVolunteerRatio.findById.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.getApplicantVolunteerRatioById({ params: { id: id() } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ error: 'Failed to fetch applicant volunteer ratio' });
    });
  });

  describe('createApplicantVolunteerRatio', () => {
    it('saves a new record with the dates converted and returns 201', async () => {
      ApplicantVolunteerRatio.findOne.mockResolvedValue(null);
      const save = jest
        .spyOn(ApplicantVolunteerRatio.prototype, 'save')
        .mockImplementation(resolveSelf);
      const res = makeResponse();

      await controller.createApplicantVolunteerRatio({ body: validBody() }, res);

      expect(ApplicantVolunteerRatio.findOne).toHaveBeenCalledWith({ role: 'Software Developer' });
      expect(save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(201);
      const saved = res.send.mock.calls[0][0];
      expect(saved).toMatchObject({
        role: 'Software Developer',
        totalApplicants: 40,
        totalHired: 5,
      });
      expect(saved.startDate).toEqual(new Date('2026-01-01'));
      expect(saved.endDate).toEqual(new Date('2026-03-31'));
    });

    it('accepts 0 applicants and 0 hired, since 0 is a real value', async () => {
      ApplicantVolunteerRatio.findOne.mockResolvedValue(null);
      jest.spyOn(ApplicantVolunteerRatio.prototype, 'save').mockImplementation(resolveSelf);
      const res = makeResponse();

      await controller.createApplicantVolunteerRatio(
        { body: { ...validBody(), totalApplicants: 0, totalHired: 0 } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.send.mock.calls[0][0]).toMatchObject({ totalApplicants: 0, totalHired: 0 });
    });

    it.each(['role', 'totalApplicants', 'totalHired', 'startDate', 'endDate'])(
      'returns 400 without touching the database when %s is missing',
      async (field) => {
        const body = validBody();
        delete body[field];
        const save = jest.spyOn(ApplicantVolunteerRatio.prototype, 'save');
        const res = makeResponse();

        await controller.createApplicantVolunteerRatio({ body }, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.send).toHaveBeenCalledWith({
          error: 'Role, totalApplicants, totalHired, startDate, and endDate are required fields',
        });
        expect(ApplicantVolunteerRatio.findOne).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      },
    );

    it('returns 400 when a record for the role already exists', async () => {
      ApplicantVolunteerRatio.findOne.mockResolvedValue({ _id: id(), role: 'Software Developer' });
      const save = jest.spyOn(ApplicantVolunteerRatio.prototype, 'save');
      const res = makeResponse();

      await controller.createApplicantVolunteerRatio({ body: validBody() }, res);

      expect(save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: "Applicant volunteer ratio for role 'Software Developer' already exists",
      });
    });

    it('returns 500 when saving fails', async () => {
      ApplicantVolunteerRatio.findOne.mockResolvedValue(null);
      jest
        .spyOn(ApplicantVolunteerRatio.prototype, 'save')
        .mockRejectedValue(new Error('write failed'));
      const res = makeResponse();

      await controller.createApplicantVolunteerRatio({ body: validBody() }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Failed to create applicant volunteer ratio',
      });
    });
  });

  describe('updateApplicantVolunteerRatio', () => {
    it('updates the record with validation on and returns the new version', async () => {
      const ratioId = id();
      const updated = { _id: ratioId, ...validBody() };
      ApplicantVolunteerRatio.findOne.mockResolvedValue(null);
      ApplicantVolunteerRatio.findByIdAndUpdate.mockResolvedValue(updated);
      const res = makeResponse();

      await controller.updateApplicantVolunteerRatio(
        { params: { id: ratioId }, body: validBody() },
        res,
      );

      // the duplicate check skips the record being edited
      expect(ApplicantVolunteerRatio.findOne).toHaveBeenCalledWith({
        role: 'Software Developer',
        _id: { $ne: ratioId },
      });
      expect(ApplicantVolunteerRatio.findByIdAndUpdate).toHaveBeenCalledWith(
        ratioId,
        {
          role: 'Software Developer',
          totalApplicants: 40,
          totalHired: 5,
          startDate: new Date('2026-01-01'),
          endDate: new Date('2026-03-31'),
        },
        { new: true, runValidators: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(updated);
    });

    it.each(['role', 'totalApplicants', 'totalHired', 'startDate', 'endDate'])(
      'returns 400 without touching the database when %s is missing',
      async (field) => {
        const body = validBody();
        delete body[field];
        const res = makeResponse();

        await controller.updateApplicantVolunteerRatio({ params: { id: id() }, body }, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.send).toHaveBeenCalledWith({
          error: 'Role, totalApplicants, totalHired, startDate, and endDate are required fields',
        });
        expect(ApplicantVolunteerRatio.findOne).not.toHaveBeenCalled();
        expect(ApplicantVolunteerRatio.findByIdAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('returns 400 when another record already uses the role', async () => {
      ApplicantVolunteerRatio.findOne.mockResolvedValue({ _id: id(), role: 'Software Developer' });
      const res = makeResponse();

      await controller.updateApplicantVolunteerRatio(
        { params: { id: id() }, body: validBody() },
        res,
      );

      expect(ApplicantVolunteerRatio.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalledWith({
        error: "Applicant volunteer ratio for role 'Software Developer' already exists",
      });
    });

    it('returns 404 when the record does not exist', async () => {
      ApplicantVolunteerRatio.findOne.mockResolvedValue(null);
      ApplicantVolunteerRatio.findByIdAndUpdate.mockResolvedValue(null);
      const res = makeResponse();

      await controller.updateApplicantVolunteerRatio(
        { params: { id: id() }, body: validBody() },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith({ error: 'Applicant volunteer ratio not found' });
    });

    it('returns 500 when the update fails', async () => {
      ApplicantVolunteerRatio.findOne.mockResolvedValue(null);
      ApplicantVolunteerRatio.findByIdAndUpdate.mockRejectedValue(new Error('write failed'));
      const res = makeResponse();

      await controller.updateApplicantVolunteerRatio(
        { params: { id: id() }, body: validBody() },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Failed to update applicant volunteer ratio',
      });
    });
  });

  describe('deleteApplicantVolunteerRatio', () => {
    it('deletes the record', async () => {
      const ratioId = id();
      ApplicantVolunteerRatio.findByIdAndDelete.mockResolvedValue({ _id: ratioId });
      const res = makeResponse();

      await controller.deleteApplicantVolunteerRatio({ params: { id: ratioId } }, res);

      expect(ApplicantVolunteerRatio.findByIdAndDelete).toHaveBeenCalledWith(ratioId);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        message: 'Applicant volunteer ratio deleted successfully',
      });
    });

    it('returns 404 when the record does not exist', async () => {
      ApplicantVolunteerRatio.findByIdAndDelete.mockResolvedValue(null);
      const res = makeResponse();

      await controller.deleteApplicantVolunteerRatio({ params: { id: id() } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).toHaveBeenCalledWith({ error: 'Applicant volunteer ratio not found' });
    });

    it('returns 500 when the delete fails', async () => {
      ApplicantVolunteerRatio.findByIdAndDelete.mockRejectedValue(new Error('db down'));
      const res = makeResponse();

      await controller.deleteApplicantVolunteerRatio({ params: { id: id() } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({
        error: 'Failed to delete applicant volunteer ratio',
      });
    });
  });
});
