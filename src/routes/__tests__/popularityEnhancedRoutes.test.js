jest.mock('../../models/popularityEnhanced', () => ({
  aggregate: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const PopularityEnhanced = require('../../models/popularityEnhanced');
const EnhancedPopularityCache = require('../../utilities/popularityEnhancedCache');
const popularityEnhancedRoutes = require('../popularityEnhancedRoutes');

describe('Enhanced Popularity Timeline date-range filtering', () => {
  let app;

  const endpoint = '/api/popularity-enhanced/timeline';

  const getMatchStage = () => PopularityEnhanced.aggregate.mock.calls[0][0][0].$match;

  beforeEach(() => {
    jest.clearAllMocks();

    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });

    jest.setSystemTime(new Date(2026, 11, 12, 12));

    EnhancedPopularityCache.clear();
    PopularityEnhanced.aggregate.mockResolvedValue([]);

    app = express();
    app.use('/api/popularity-enhanced', popularityEnhancedRoutes);
  });

  afterEach(() => {
    EnhancedPopularityCache.clear();
    jest.useRealTimers();
  });

  describe('Relative date ranges', () => {
    test.each([
      ['3months', new Date(2026, 9, 1)],
      ['6months', new Date(2026, 6, 1)],
      ['12months', new Date(2026, 0, 1)],
      ['3', new Date(2026, 9, 1)],
      ['6', new Date(2026, 6, 1)],
      ['12', new Date(2026, 0, 1)],
    ])('applies the correct calendar boundaries for range=%s', async (range, startDate) => {
      const response = await request(app).get(endpoint).query({ range });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);

      expect(getMatchStage()).toEqual({
        isActive: true,
        timestamp: {
          $gte: startDate,
          $lt: new Date(2027, 0, 1),
        },
      });
    });

    test('handles month-end rollover for the six-month filter', async () => {
      jest.setSystemTime(new Date(2026, 6, 31, 12));

      const response = await request(app).get(endpoint).query({ range: '6months' });

      expect(response.status).toBe(200);

      expect(getMatchStage().timestamp).toEqual({
        $gte: new Date(2026, 1, 1),
        $lt: new Date(2026, 7, 1),
      });
    });

    test('handles date ranges crossing a calendar year', async () => {
      jest.setSystemTime(new Date(2026, 0, 31, 12));

      const response = await request(app).get(endpoint).query({ range: '6months' });

      expect(response.status).toBe(200);

      expect(getMatchStage().timestamp).toEqual({
        $gte: new Date(2025, 7, 1),
        $lt: new Date(2026, 1, 1),
      });
    });
  });

  describe('All Time filtering', () => {
    test.each(['all', 'ALL', ' All ', ''])(
      'does not restrict timestamps for range="%s"',
      async (range) => {
        const response = await request(app).get(endpoint).query({ range });

        expect(response.status).toBe(200);
        expect(getMatchStage()).toEqual({
          isActive: true,
        });
      },
    );

    test('returns unrestricted historical data when range is omitted', async () => {
      const response = await request(app).get(endpoint);

      expect(response.status).toBe(200);
      expect(getMatchStage()).toEqual({
        isActive: true,
      });
    });
  });

  describe('Invalid date ranges', () => {
    test.each(['invalid', '0', '-6', '6abc', '1.5', '999999999999999999999', '999999999'])(
      'rejects invalid range=%s',
      async (range) => {
        const response = await request(app).get(endpoint).query({ range });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({
          success: false,
          error: 'Invalid time range',
        });

        expect(PopularityEnhanced.aggregate).not.toHaveBeenCalled();
      },
    );
  });

  describe('Compatibility with existing filters', () => {
    test('preserves custom date ranges over relative ranges', async () => {
      const response = await request(app).get(endpoint).query({
        range: '6months',
        start: '2025-09',
        end: '2025-11',
      });

      expect(response.status).toBe(200);

      expect(getMatchStage().timestamp).toEqual({
        $gte: new Date(2025, 8, 1),
        $lte: new Date(2025, 10, 30, 23, 59, 59, 999),
      });
    });

    test('preserves role filtering when All Time is selected', async () => {
      const response = await request(app).get(endpoint).query({
        range: 'all',
        roles: 'Data Scientist',
      });

      expect(response.status).toBe(200);

      expect(getMatchStage()).toEqual({
        isActive: true,
        role: {
          $in: [/Data Scientist/i],
        },
      });
    });

    test('preserves low-volume filtering for relative date ranges', async () => {
      const response = await request(app).get(endpoint).query({
        range: '6months',
        includeLowVolume: 'false',
      });

      expect(response.status).toBe(200);

      expect(getMatchStage()).toEqual({
        isActive: true,
        timestamp: {
          $gte: new Date(2026, 6, 1),
          $lt: new Date(2027, 0, 1),
        },
        hitsCount: {
          $gte: 10,
        },
      });
    });
  });

  describe('Cache behavior', () => {
    test('uses separate cached results for different date ranges', async () => {
      const firstResponse = await request(app).get(endpoint).query({ range: '6months' });

      const secondResponse = await request(app).get(endpoint).query({ range: 'all' });

      const thirdResponse = await request(app).get(endpoint).query({ range: '6months' });

      expect(firstResponse.status).toBe(200);
      expect(secondResponse.status).toBe(200);
      expect(thirdResponse.status).toBe(200);

      expect(firstResponse.body.cached).toBe(false);
      expect(secondResponse.body.cached).toBe(false);
      expect(thirdResponse.body.cached).toBe(true);

      expect(PopularityEnhanced.aggregate).toHaveBeenCalledTimes(2);
    });
  });
});
