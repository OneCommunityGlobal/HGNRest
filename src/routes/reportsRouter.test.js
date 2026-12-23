// One stub per handler name the router reads from the controller
const mockHandlers = {};

jest.mock(
  '../controllers/reportsController',
  () => () =>
    new Proxy(mockHandlers, {
      get: (handlers, name) => {
        handlers[name] = handlers[name] || jest.fn();
        return handlers[name];
      },
    }),
);

const reportsRouter = require('./reportsRouter');

describe('reportsRouter weekly summaries routes', () => {
  const router = reportsRouter();

  test.each([
    ['/reports/weeklysummaries', 'getWeeklySummaries'],
    ['/reports/weeklysummaries/teamcodes', 'getAllDistinctTeamCodes'],
    ['/reports/weeklysummaries/bio', 'getWeeklySummariesBio'],
  ])('registers GET %s to the %s handler', (path, handlerName) => {
    const routeLayer = router.stack.find(
      (layer) => layer.route?.path === path && layer.route?.methods?.get,
    );

    expect(routeLayer).toBeDefined();
    expect(routeLayer.route.stack[0].handle).toBe(mockHandlers[handlerName]);
  });
});
