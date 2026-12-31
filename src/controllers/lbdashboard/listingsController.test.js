jest.mock('jsonwebtoken', () => ({ verify: jest.fn() }));
jest.mock('../../models/role', () => ({ findOne: jest.fn() }));
jest.mock('../../utilities/AzureBlobImages', () => ({}));

const jwt = require('jsonwebtoken');
const Role = require('../../models/role');
const listingsController = require('./listingsController');

describe('getListingById host contact', () => {
  const creator = { _id: 'host', firstName: 'Alex', lastName: 'Host' };
  const editor = { _id: 'editor', firstName: 'Eli', lastName: 'Editor' };
  const Listing = { findById: jest.fn() };
  const { getListingById } = listingsController(Listing);

  beforeEach(() => {
    jwt.verify.mockReturnValue({ userid: 'guest', expiryTimestamp: Date.now() + 60000 });
    Role.findOne.mockResolvedValue(null);
  });

  async function fetchDetails(createdBy) {
    const req = { headers: { authorization: 'test-token' }, body: { id: 'cottage' } };
    const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
    const lean = jest.fn().mockResolvedValue({
      _id: req.body.id,
      createdBy,
      updatedBy: editor,
      amenities: ['WiFi'],
    });
    const populate = jest.fn().mockReturnValue({ lean });
    Listing.findById.mockReturnValue({ populate });

    await getListingById(req, res);

    expect(Listing.findById).toHaveBeenCalledWith('cottage');
    expect(populate).toHaveBeenCalledWith([
      { path: 'createdBy', select: '_id firstName lastName email privacySettings.email' },
      { path: 'updatedBy', select: '_id firstName lastName' },
    ]);
    expect(res.json).toHaveBeenCalledWith({
      status: 200,
      data: expect.objectContaining({ unitAmenities: ['WiFi'], updatedBy: editor }),
    });
    return res.json.mock.calls[0][0].data;
  }

  it.each([true, undefined])(
    'returns only the permitted host email (visibility %s)',
    async (visible) => {
      const data = await fetchDetails({
        ...creator,
        email: ' host+inbox@example.org ',
        privacySettings: visible === undefined ? undefined : { email: visible },
      });

      expect(data.hostEmail).toBe('host+inbox@example.org');
      expect(data.createdBy).toEqual(creator);
    },
  );

  it.each([
    [
      'private email',
      { ...creator, email: 'hidden@example.org', privacySettings: { email: false } },
    ],
    ['deleted creator', null],
    ['missing email', creator],
    ['blank email', { ...creator, email: '  ' }],
    ['invalid email', { ...creator, email: 'no-domain' }],
    ['multiple recipients', { ...creator, email: 'one@example.org,two@example.org' }],
    ['line break', { ...creator, email: 'one@example.org\r\nBcc: two@example.org' }],
  ])('keeps the listing usable without exposing a %s', async (reason, profile) => {
    const data = await fetchDetails(profile);
    expect(data.hostEmail).toBeNull();
    expect(data.createdBy).toEqual(profile ? creator : null);
    expect(JSON.stringify(data)).not.toMatch(/@|privacySettings/);
  });
});
