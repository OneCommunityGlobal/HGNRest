const User = require('../models/userProfile');
const Notification = require('../models/notification');

module.exports = async function notifyPinterestFailure(title, uncertain = false) {
  try {
    const owners = await User.find({ role: 'Owner', isActive: true }, '_id');
    if (!owners.length) throw new Error('No active owner');
    const action = uncertain
      ? 'Check Pinterest before retrying to avoid a duplicate.'
      : 'Review the pin and account connection.';
    const label = String(title || 'Scheduled pin')
      .replace(/[<>]/g, '')
      .slice(0, 100);
    await Notification.insertMany(
      owners.map((owner) => ({
        sender: owners[0]._id,
        recipient: owner._id,
        isSystemGenerated: true,
        message: `Pinterest could not confirm publication of "${label}". ${action}`,
      })),
    );
  } catch {
    console.error('Unable to deliver Pinterest failure notification');
  }
};
