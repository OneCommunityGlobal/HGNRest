const {
  summarizeWinningVsAverageBids,
  parseWinningVsAverageQuery,
} = require('../winningVsAverageBidHelpers');

const listings = [
  { _id: 'l1', title: 'Cabin A', village: 'v1' },
  { _id: 'l2', title: 'Cabin B', village: 'v1' },
];
const villages = [{ _id: 'v1', name: 'Eco Village' }];
const bid = (price, at) => ({ bidPrice: price, createdDatetime: new Date(at) });
const deadlines = [
  {
    listingId: 'l1',
    isClosed: true,
    endDate: new Date('2026-03-10'),
    biddingHistory: [bid('100', '2026-03-01'), bid('200', '2026-03-05')],
  },
  {
    listingId: 'l2',
    isClosed: false,
    endDate: new Date('2026-04-10'),
    biddingHistory: [bid('300', '2026-04-01')],
  },
];

describe('summarizeWinningVsAverageBids', () => {
  it('computes average and confirmed winning bids per listing', () => {
    const { data } = summarizeWinningVsAverageBids({ deadlines, listings, villages });
    expect(data).toEqual([
      expect.objectContaining({ id: 'l1', averageBid: 150, winningBid: 200, totalBids: 2 }),
      expect.objectContaining({ id: 'l2', averageBid: 300, winningBid: null, totalBids: 1 }),
    ]);
  });

  it('returns identical results for identical filters', () => {
    const args = { deadlines, listings, villages, category: 'village' };
    expect(summarizeWinningVsAverageBids(args)).toEqual(summarizeWinningVsAverageBids(args));
  });

  it('groups by village and applies the date range', () => {
    const { data } = summarizeWinningVsAverageBids({
      deadlines,
      listings,
      villages,
      category: 'village',
      start: new Date('2026-03-04'),
      end: new Date('2026-03-31'),
    });
    expect(data).toEqual([
      expect.objectContaining({ id: 'v1', averageBid: 200, winningBid: 200, totalBids: 1 }),
    ]);
  });

  it('returns empty data when nothing matches', () => {
    const { data } = summarizeWinningVsAverageBids({ deadlines, listings, villages, ids: ['x'] });
    expect(data).toEqual([]);
  });
  it('resolves villages stored by name on the listing', () => {
    const { data, filters } = summarizeWinningVsAverageBids({
      deadlines,
      listings: [
        { _id: 'l1', title: 'Cabin A', village: 'Earthbag Village' },
        { _id: 'l2', title: 'Cabin B', village: 'Tiny House Village' },
      ],
      villages: [{ _id: '64b000000000000000000001', name: 'Earthbag Village' }],
      category: 'village',
    });
    expect(data.map((d) => [d.id, d.name])).toEqual([
      ['64b000000000000000000001', 'Earthbag Village'],
      ['Tiny House Village', 'Tiny House Village'],
    ]);
    expect(filters.villages.map((v) => v.name)).toEqual(['Earthbag Village', 'Tiny House Village']);
  });
});

describe('parseWinningVsAverageQuery', () => {
  const listingId = '64b000000000000000000001';

  it('applies defaults', () => {
    expect(parseWinningVsAverageQuery({})).toEqual({
      start: null,
      end: null,
      category: 'property',
      ids: [],
      limit: 10,
    });
  });

  it('parses dates, ids and limit', () => {
    const query = parseWinningVsAverageQuery({
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      ids: ` ${listingId} ,`,
      limit: '5',
    });
    expect(query.ids).toEqual([listingId]);
    expect(query.limit).toBe(5);
    expect(query.start).toEqual(new Date('2026-03-01'));
  });

  it('accepts village names as ids for the village category', () => {
    expect(
      parseWinningVsAverageQuery({ category: 'village', ids: 'Earthbag Village' }).ids,
    ).toEqual(['Earthbag Village']);
  });

  it.each([
    [{ category: 'city' }, 'category must be "property" or "village"'],
    [{ startDate: 'not-a-date' }, 'Invalid startDate or endDate'],
    [{ startDate: '2026-04-01', endDate: '2026-03-01' }, 'startDate must be before endDate'],
    [{ limit: '0' }, 'limit must be between 1 and 50'],
    [{ limit: '51' }, 'limit must be between 1 and 50'],
    [{ ids: 'Earthbag Village' }, 'ids must be valid listing ObjectIds'],
  ])('rejects %o', (input, error) => {
    expect(parseWinningVsAverageQuery(input)).toEqual({ error });
  });
});
