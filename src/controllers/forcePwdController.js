const bcrypt = require('bcryptjs');
const { verifyForcePasswordToken, isTokenUsed } = require('../utilities/forcePasswordToken');

const LOG_IN_AGAIN = { error: 'Please log in again to set your password' };

const forcePwdcontroller = function (userProfile) {
  const forcePwd = async function forcePwd(req, res) {
    const { newpassword } = req.body;
    // The account comes from the token
    const claims = verifyForcePasswordToken(req.headers.authorization);

    if (!claims) {
      return res.status(401).send(LOG_IN_AGAIN);
    }

    try {
      const user = await userProfile.findById(claims.sub, 'password');
      if (!user) {
        return res.status(404).send({ error: 'User not found' });
      }
      if (isTokenUsed(claims, user)) {
        return res.status(401).send(LOG_IN_AGAIN);
      }

      const passwordMatch = await bcrypt.compare(newpassword, user.password);
      if (passwordMatch) {
        return res.status(400).send({ error: 'Please do not use default password' });
      }

      // A temporary password ends with the change
      user.set({ password: newpassword, resetPwd: undefined });

      try {
        await user.save();
        return res.status(200).send({ message: 'password Reset' });
      } catch (saveError) {
        return res.status(500).send({ error: 'Error happened when saving user' });
      }
    } catch (error) {
      return res.status(500).send({ error: 'Error happened when finding user' });
    }
  };

  return {
    forcePwd,
  };
};

module.exports = forcePwdcontroller;
