const moment = require('moment-timezone');

const getServerTime = (req, res) => {
  const serverTime = moment().tz('America/Los_Angeles');

  return res.status(200).json({
    serverTime: serverTime.toISOString(),
    date: serverTime.format('YYYY-MM-DD'),
    timezone: 'America/Los_Angeles',
    timestamp: serverTime.valueOf(),
  });
};

module.exports = {
  getServerTime,
};
