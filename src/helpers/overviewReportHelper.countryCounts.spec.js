const UserProfile = require('../models/userProfile');
const MapLocation = require('../models/mapLocation');
const overviewReportHelper = require('./overviewReportHelper');

describe('getCountryCounts', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('counts active countries only for map-eligible volunteers', async () => {
    const profiles = [
      { isActive: true, location: { country: 'United States', coords: { lat: 34, lng: -118 } } },
      { isActive: true, location: { country: ' United States of America ' } },
      { isActive: false, location: { country: 'Canada', coords: { lat: 45, lng: -75 } } },
      { isActive: true, location: { country: 'United Kingdom', coords: { lat: 0, lng: 0 } } },
      { isActive: false, location: { country: 'Reino Unido' } },
      {
        isActive: true,
        location: { country: '  ', coords: { lat: 48 } },
        homeCountry: { country: 'France' },
      },
      { isActive: true, location: { country: '' } },
    ];
    const lean = jest.fn().mockResolvedValue(profiles);
    const find = jest.spyOn(UserProfile, 'find').mockReturnValue({ lean });

    const counts = await overviewReportHelper().getCountryCounts([]);

    expect(find).toHaveBeenCalledWith(
      {},
      {
        isActive: 1,
        'location.country': 1,
        'location.coords.lat': 1,
        'location.coords.lng': 1,
        'homeCountry.country': 1,
      },
    );
    expect(counts).toEqual({
      allTime: 4,
      active: 2,
      allTimeCountries: ['canada', 'france', 'united kingdom', 'united states'],
      activeCountries: ['united kingdom', 'united states'],
    });
  });
});
it('includes historical contributors in the all-time country count', async () => {
  const profiles = [
    {
      isActive: true,
      location: { country: 'Canada', coords: { lat: 45, lng: -75 } },
    },
  ];

  jest.spyOn(UserProfile, 'find').mockReturnValue({
    lean: jest.fn().mockResolvedValue(profiles),
  });

  const historicalLocations = [
    { location: { country: 'Brazil' } },
    { location: { country: 'Japan' } },
  ];

  const counts = await overviewReportHelper().getCountryCounts(historicalLocations);

  expect(counts).toEqual({
    allTime: 3,
    active: 1,
    allTimeCountries: ['brazil', 'canada', 'japan'],
    activeCountries: ['canada'],
  });
});

it('prevents duplicate countries across historical and current profiles', async () => {
  jest.spyOn(UserProfile, 'find').mockReturnValue({
    lean: jest
      .fn()
      .mockResolvedValue([
        { location: { country: 'United States' } },
        { location: { country: 'Canada' } },
      ]),
  });

  const historicalLocations = [
    { location: { country: 'USA' } },
    { location: { country: '  canada  ' } },
    { location: { country: 'United States of America' } },
    { location: { country: 'Brazil' } },
    { location: { country: 'BRAZIL' } },
  ];

  const counts = await overviewReportHelper().getCountryCounts(historicalLocations);

  expect(counts).toEqual({
    allTime: 3,
    active: 0,
    allTimeCountries: ['brazil', 'canada', 'united states'],
    activeCountries: [],
  });
});

it('ignores missing and empty historical countries', async () => {
  jest.spyOn(UserProfile, 'find').mockReturnValue({
    lean: jest.fn().mockResolvedValue([]),
  });

  const historicalLocations = [
    { location: { country: '' } },
    { location: { country: '   ' } },
    { location: { country: null } },
    { location: {} },
    {},
  ];

  const counts = await overviewReportHelper().getCountryCounts(historicalLocations);

  expect(counts).toEqual({
    allTime: 0,
    active: 0,
    allTimeCountries: [],
    activeCountries: [],
  });
});
it('loads historical countries when locations are not supplied', async () => {
  jest.spyOn(UserProfile, 'find').mockReturnValue({
    lean: jest.fn().mockResolvedValue([
      {
        isActive: true,
        location: {
          country: 'Canada',
          coords: { lat: 45, lng: -75 },
        },
      },
    ]),
  });

  const findLocations = jest.spyOn(MapLocation, 'find').mockReturnValue({
    lean: jest
      .fn()
      .mockResolvedValue([
        { location: { country: 'Brazil' } },
        { location: { country: 'Japan' } },
        { location: { country: 'CANADA' } },
      ]),
  });

  const counts = await overviewReportHelper().getCountryCounts();

  expect(findLocations).toHaveBeenCalledWith({}, { 'location.country': 1 });
  expect(counts).toEqual({
    allTime: 3,
    active: 1,
    allTimeCountries: ['brazil', 'canada', 'japan'],
    activeCountries: ['canada'],
  });
});
