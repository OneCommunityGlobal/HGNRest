// Runs after the login check, which sets req.user
const ownersOnly = (req, res, next) => {
  if (req.user?.role === 'Owner') return next();

  return res.status(403).json({ error: 'You are not authorized to use this route' });
};

module.exports = ownersOnly;
