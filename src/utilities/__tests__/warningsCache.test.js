describe('warningsCache', () => {
  let warningsCache;

  beforeEach(() => {
    // Reload the module so each test starts with the flag at its default value
    jest.resetModules();
    warningsCache = require('../warningsCache');
  });

  it('starts with warnings info not outdated', () => {
    expect(warningsCache.areWarningsInfoOutdated()).toBe(false);
  });

  it('setOutdatedWarningsFlag marks warnings info as outdated', () => {
    warningsCache.setOutdatedWarningsFlag();

    expect(warningsCache.areWarningsInfoOutdated()).toBe(true);
  });

  it('clearOutdatedWarningsFlag resets the flag after it was set', () => {
    warningsCache.setOutdatedWarningsFlag();
    warningsCache.clearOutdatedWarningsFlag();

    expect(warningsCache.areWarningsInfoOutdated()).toBe(false);
  });

  it('keeps the flag set when set is called more than once', () => {
    warningsCache.setOutdatedWarningsFlag();
    warningsCache.setOutdatedWarningsFlag();

    expect(warningsCache.areWarningsInfoOutdated()).toBe(true);
  });

  it('keeps the flag cleared when clear is called without a set', () => {
    warningsCache.clearOutdatedWarningsFlag();

    expect(warningsCache.areWarningsInfoOutdated()).toBe(false);
  });

  it('shares the flag between all modules that require it', () => {
    const otherImport = require('../warningsCache');

    otherImport.setOutdatedWarningsFlag();

    expect(warningsCache.areWarningsInfoOutdated()).toBe(true);
  });
});
