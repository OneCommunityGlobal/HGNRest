const { requireListingAndBiddingAdvancedAccess } = require('../../../middleware/requirePermission');
const listingsRouter = require('../listingsRouter');
const biddingRouter = require('../biddingRouter');
const bidDeadlinesRouter = require('../bidDeadlinesRouter');
const villagesRouter = require('../villages');

// Map "METHOD path" -> handler chain for every route on a router.
const getRouteHandlers = (router) => {
  const routes = {};
  router.stack
    .filter((layer) => layer.route)
    .forEach((layer) => {
      layer.route.stack.forEach((routeLayer) => {
        const key = `${routeLayer.method.toUpperCase()} ${layer.route.path}`;
        routes[key] = routes[key] || [];
        routes[key].push(routeLayer.handle);
      });
    });
  return routes;
};

const routers = {
  listings: getRouteHandlers(listingsRouter({})),
  bidding: getRouteHandlers(biddingRouter()),
  bidDeadlines: getRouteHandlers(bidDeadlinesRouter),
  villages: getRouteHandlers(villagesRouter),
};

describe('listingAndBiddingAdvancedAccess route protection', () => {
  const protectedRoutes = [
    ['listings', 'POST /listings'],
    ['listings', 'PUT /listings/id'],
    ['listings', 'DELETE /listings/id'],
    ['bidding', 'POST /bidding'],
    ['bidding', 'PUT /bidding'],
    ['bidding', 'DELETE /bidding'],
    ['bidDeadlines', 'POST /bidDeadlines'],
    ['villages', 'POST /'],
    ['villages', 'PUT /:id'],
    ['villages', 'DELETE /:id'],
  ];

  it.each(protectedRoutes)(
    '%s: %s runs the permission check first (before multer replaces req.body)',
    (router, route) => {
      const handlers = routers[router][route];
      expect(handlers).toBeDefined();
      expect(handlers[0]).toBe(requireListingAndBiddingAdvancedAccess);
    },
  );

  const openRoutes = [
    ['listings', 'GET /listings'],
    ['listings', 'POST /listing/getById'],
    ['listings', 'GET /listings/id'],
    ['bidding', 'GET /biddings'],
    ['bidding', 'GET /bidding/id'],
    ['bidDeadlines', 'GET /bidDeadlines'],
    ['villages', 'GET /'],
    ['villages', 'GET /:id'],
    ['villages', 'GET /region/:regionId'],
  ];

  it.each(openRoutes)('%s: %s stays open to regular users', (router, route) => {
    const handlers = routers[router][route];
    expect(handlers).toBeDefined();
    expect(handlers).not.toContain(requireListingAndBiddingAdvancedAccess);
  });
});
