const ALLOWED_ROLES = new Set(['Owner', 'Administrator']);

const requireKitchenInventoryRole = (req, res, next) => {
  const role = req.user?.role || req.body?.requestor?.role;
  if (!ALLOWED_ROLES.has(role)) {
    return res.status(403).json({ message: 'You are not authorized to access this resource' });
  }
  return next();
};

// Inventory dashboards include managers. Orders and suppliers have narrower access.
requireKitchenInventoryRole.forInventory = (req, res, next) => {
  if (req.user?.role === 'Manager') return next();
  if (!req.user?.role) return res.status(401).json({ message: 'Authentication required.' });
  return requireKitchenInventoryRole(req, res, next);
};

module.exports = requireKitchenInventoryRole;
