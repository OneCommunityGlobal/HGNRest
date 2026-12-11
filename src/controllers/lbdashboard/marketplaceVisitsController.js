const MarketplaceVisits = require('../../models/lbdashboard/marketplaceVisits');

const recordMarketplaceVisit = async (req, res) => {
  try {
    const { visitorId } = req.body;

    if (
      typeof visitorId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(visitorId)
    ) {
      return res.status(400).json({ error: 'Invalid visitor ID' });
    }

    await MarketplaceVisits.create({
      visitorId,
      visitedAt: new Date(),
    });

    return res.status(201).json({
      message: 'Marketplace visit recorded successfully',
    });
  } catch (error) {
    return res.status(500).json({
      error: 'Unable to record marketplace visit',
    });
  }
};

module.exports = { recordMarketplaceVisit };
