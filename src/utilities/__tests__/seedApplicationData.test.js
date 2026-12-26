// Every outside dependency is mocked: dotenv never reads the real .env, mongoose never
// opens a connection, and the Application model never reaches a database.
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('mongoose', () => ({ connect: jest.fn() }));
jest.mock('../../models/application', () => ({
  countDocuments: jest.fn(),
  deleteMany: jest.fn(),
  insertMany: jest.fn(),
  distinct: jest.fn(),
  find: jest.fn(),
}));

const crypto = require('crypto');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const Application = require('../../models/application');
const { seedDatabase, generateSampleData } = require('../seedApplicationData');

const COUNTRY_CODES = [
  'USA',
  'CAN',
  'GBR',
  'DEU',
  'FRA',
  'IND',
  'CHN',
  'JPN',
  'AUS',
  'BRA',
  'MEX',
  'NGA',
  'ZAF',
  'ESP',
  'ITA',
];
const SOURCES = [
  'job_listing',
  'search_results',
  'company_page',
  'social_media',
  'email_campaign',
  'referral_link',
  'advertisement',
  'direct_application',
];
const RECORD_KEYS = [
  'applicationSource',
  'country',
  'countryName',
  'jobId',
  'jobTitle',
  'numberOfApplicants',
  'region',
  'role',
  'timestamp',
].sort();
const ENV_KEYS = ['user', 'password', 'cluster', 'dbName', 'appName'];
const FAKE_ENV = {
  user: 'u',
  password: 'p@ss/w:rd',
  cluster: 'c.example',
  dbName: 'db',
  appName: 'app',
};
const DAY_MS = 24 * 60 * 60 * 1000;

const daySpan = (data) => {
  const times = data.map((record) => record.timestamp.getTime());
  return Math.round((Math.max(...times) - Math.min(...times)) / DAY_MS);
};

describe('seedApplicationData', () => {
  let savedEnv;
  let savedArgv;
  let exitSpy;
  let logSpy;
  let errorSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    savedArgv = process.argv;
    process.argv = ['node', 'seedApplicationData.js'];
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    ENV_KEYS.forEach((key) => {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    });
    process.argv = savedArgv;
    jest.restoreAllMocks();
  });

  it('loads with dotenv and mongoose replaced by mocks', () => {
    expect(jest.isMockFunction(dotenv.config)).toBe(true);
    expect(jest.isMockFunction(mongoose.connect)).toBe(true);
  });

  describe('generateSampleData', () => {
    it('returns a non-empty array of records with the expected keys', () => {
      const data = generateSampleData();

      expect(Array.isArray(data)).toBe(true);
      expect(data.length).toBeGreaterThan(0);
      data.forEach((record) => {
        expect(Object.keys(record).sort()).toEqual(RECORD_KEYS);
      });
    });

    it('keeps every field within its allowed values', () => {
      const data = generateSampleData();

      data.forEach((record) => {
        expect(COUNTRY_CODES).toContain(record.country);
        expect(SOURCES).toContain(record.applicationSource);
        expect(Number.isInteger(record.numberOfApplicants)).toBe(true);
        expect(record.numberOfApplicants).toBeGreaterThanOrEqual(1);
        expect(record.numberOfApplicants).toBeLessThanOrEqual(20);
        expect(record.jobId).toMatch(/^job-\d+$/);
        expect(Number(record.jobId.slice(4))).toBeLessThan(100);
        expect(record.jobTitle).toBe(`${record.role} Position`);
        expect(record.timestamp).toBeInstanceOf(Date);
      });
    });

    it('spreads timestamps over the past 90 days', () => {
      const before = Date.now();
      const data = generateSampleData();
      const times = data.map((record) => record.timestamp.getTime());

      expect(daySpan(data)).toBe(89);
      expect(Math.max(...times)).toBeGreaterThanOrEqual(before);
      expect(new Set(data.map((record) => record.timestamp.toDateString())).size).toBe(90);
    });

    it('never picks the same country twice on a day or the same role twice for a country', () => {
      const data = generateSampleData();
      const seen = new Set();

      data.forEach((record) => {
        const key = `${record.timestamp.getTime()}|${record.country}|${record.role}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      });
    });

    it('uses the lowest values when randomInt returns its minimum', () => {
      jest.spyOn(crypto, 'randomInt').mockImplementation((min) => min);

      const data = generateSampleData();

      // 90 days x 3 countries x 1 role
      expect(data).toHaveLength(270);
      data.forEach((record) => {
        expect(record.numberOfApplicants).toBe(1);
        expect(record.jobId).toBe('job-0');
        expect(record.applicationSource).toBe('job_listing');
      });
      // A shuffle that always swaps with index 0 rotates the list left by one.
      expect(data.slice(0, 3).map((record) => record.country)).toEqual(['CAN', 'GBR', 'DEU']);
      expect(data.every((record) => record.role === 'Frontend Developer')).toBe(true);
    });

    it('uses the highest values and keeps source order when randomInt returns its maximum', () => {
      jest.spyOn(crypto, 'randomInt').mockImplementation((min, max) => max - 1);

      const data = generateSampleData();

      // 90 days x 7 countries x 3 roles
      expect(data).toHaveLength(1890);
      data.forEach((record) => {
        expect(record.numberOfApplicants).toBe(20);
        expect(record.jobId).toBe('job-99');
        expect(record.applicationSource).toBe('direct_application');
      });
      expect(data.slice(0, 7).map((record) => record.country)).toEqual([
        'USA',
        'USA',
        'USA',
        'CAN',
        'CAN',
        'CAN',
        'GBR',
      ]);
      expect(data.slice(0, 3).map((record) => record.role)).toEqual([
        'Software Developer',
        'Frontend Developer',
        'Backend Developer',
      ]);
      expect(data[0]).toMatchObject({
        countryName: 'United States',
        region: 'North America',
        jobTitle: 'Software Developer Position',
      });
    });
  });

  describe('seedDatabase', () => {
    const recentApps = [
      { countryName: 'India', country: 'IND', role: 'QA Engineer', numberOfApplicants: 4 },
      { countryName: 'Spain', country: 'ESP', role: 'Data Analyst', numberOfApplicants: 9 },
    ];
    let limit;
    let sort;

    const setEnv = (overrides = {}) => {
      Object.entries({ ...FAKE_ENV, ...overrides }).forEach(([key, value]) => {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      });
    };

    beforeEach(() => {
      setEnv();
      mongoose.connect.mockResolvedValue(undefined);
      Application.countDocuments.mockResolvedValueOnce(0).mockResolvedValueOnce(42);
      Application.deleteMany.mockResolvedValue({ deletedCount: 5 });
      Application.insertMany.mockImplementation((docs) => Promise.resolve(docs));
      Application.distinct.mockImplementation((field) =>
        Promise.resolve(field === 'country' ? ['IND', 'ESP'] : ['QA Engineer']),
      );
      limit = jest.fn().mockResolvedValue(recentApps);
      sort = jest.fn(() => ({ limit }));
      Application.find.mockReturnValue({ sort });
    });

    it.each(['user', 'password', 'cluster', 'dbName'])(
      'exits with 1 and never connects when %s is missing',
      async (missingKey) => {
        setEnv({ [missingKey]: undefined });

        await seedDatabase();

        expect(mongoose.connect).not.toHaveBeenCalled();
        expect(Application.countDocuments).not.toHaveBeenCalled();
        expect(Application.insertMany).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          '❌ Error seeding database:',
          expect.objectContaining({
            message: 'MongoDB connection parameters not found in environment variables',
          }),
        );
        expect(exitSpy).toHaveBeenCalledTimes(1);
        expect(exitSpy).toHaveBeenCalledWith(1);
      },
    );

    it('connects with a mongodb+srv URI built from the env and an encoded password', async () => {
      await seedDatabase();

      expect(mongoose.connect).toHaveBeenCalledTimes(1);
      expect(mongoose.connect).toHaveBeenCalledWith(
        'mongodb+srv://u:p%40ss%2Fw%3Ard@c.example/db?retryWrites=true&w=majority&appName=app',
        { useNewUrlParser: true, useUnifiedTopology: true, useFindAndModify: false },
      );
    });

    it('inserts sample data into an empty collection, prints a summary and exits with 0', async () => {
      await seedDatabase();

      expect(Application.deleteMany).not.toHaveBeenCalled();
      expect(Application.insertMany).toHaveBeenCalledTimes(1);
      const [inserted] = Application.insertMany.mock.calls[0];
      expect(inserted.length).toBeGreaterThan(0);
      expect(Object.keys(inserted[0]).sort()).toEqual(RECORD_KEYS);

      expect(Application.countDocuments).toHaveBeenCalledTimes(2);
      expect(Application.distinct).toHaveBeenCalledWith('country');
      expect(Application.distinct).toHaveBeenCalledWith('role');
      expect(sort).toHaveBeenCalledWith({ timestamp: -1 });
      expect(limit).toHaveBeenCalledWith(5);

      expect(logSpy).toHaveBeenCalledWith('   Total Applications: 42');
      expect(logSpy).toHaveBeenCalledWith('   Countries: 2 (IND, ESP)');
      expect(logSpy).toHaveBeenCalledWith('   Roles: 1 (QA Engineer)');
      expect(logSpy).toHaveBeenCalledWith('   1. India (IND) - QA Engineer - 4 applicants');
      expect(logSpy).toHaveBeenCalledWith('   2. Spain (ESP) - Data Analyst - 9 applicants');
      expect(logSpy).not.toHaveBeenCalledWith('⚠️  Database already has application data.');
      expect(errorSpy).not.toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('keeps existing data and adds to it when --clear is not passed', async () => {
      Application.countDocuments.mockReset();
      Application.countDocuments.mockResolvedValueOnce(7).mockResolvedValueOnce(300);

      await seedDatabase();

      expect(Application.deleteMany).not.toHaveBeenCalled();
      expect(Application.insertMany).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith('📊 Existing applications in database: 7');
      expect(logSpy).toHaveBeenCalledWith('⚠️  Database already has application data.');
      expect(logSpy).toHaveBeenCalledWith('📝 Adding sample data alongside existing data...');
      expect(logSpy).not.toHaveBeenCalledWith('🗑️  Clearing existing data...');
      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('clears existing data before inserting when --clear is passed', async () => {
      process.argv = ['node', 'seedApplicationData.js', '--clear'];
      Application.countDocuments.mockReset();
      Application.countDocuments.mockResolvedValueOnce(7).mockResolvedValueOnce(300);

      await seedDatabase();

      expect(Application.deleteMany).toHaveBeenCalledTimes(1);
      expect(Application.deleteMany).toHaveBeenCalledWith({});
      expect(Application.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        Application.insertMany.mock.invocationCallOrder[0],
      );
      expect(logSpy).toHaveBeenCalledWith('🗑️  Clearing existing data...');
      expect(logSpy).toHaveBeenCalledWith('✅ Existing data cleared');
      expect(logSpy).not.toHaveBeenCalledWith('📝 Adding sample data alongside existing data...');
      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('does not clear an empty collection even when --clear is passed', async () => {
      process.argv = ['node', 'seedApplicationData.js', '--clear'];

      await seedDatabase();

      expect(Application.deleteMany).not.toHaveBeenCalled();
      expect(Application.insertMany).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('logs the error and exits with 1 when the connection fails', async () => {
      const failure = new Error('connect failed');
      mongoose.connect.mockRejectedValue(failure);

      await seedDatabase();

      expect(Application.countDocuments).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith('❌ Error seeding database:', failure);
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('logs the error and exits with 1 when insertMany rejects', async () => {
      const failure = new Error('insert failed');
      Application.insertMany.mockRejectedValue(failure);

      await seedDatabase();

      expect(Application.distinct).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalledWith('✅ Sample data inserted successfully!');
      expect(errorSpy).toHaveBeenCalledWith('❌ Error seeding database:', failure);
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('prints no recent applications when the collection returns none', async () => {
      limit.mockResolvedValue([]);

      await seedDatabase();

      expect(logSpy).toHaveBeenCalledWith('\n📋 Sample Recent Applications:');
      expect(logSpy).not.toHaveBeenCalledWith(expect.stringMatching(/^ {3}1\. /));
      expect(exitSpy).toHaveBeenCalledWith(0);
    });
  });

  it('does not run seedDatabase on import when loaded by another module', () => {
    let isolatedMongoose;
    let isolatedDotenv;
    jest.isolateModules(() => {
      require('../seedApplicationData');
      isolatedMongoose = require('mongoose');
      isolatedDotenv = require('dotenv');
    });

    expect(isolatedDotenv.config).toHaveBeenCalledTimes(1);
    expect(isolatedMongoose.connect).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });
});
