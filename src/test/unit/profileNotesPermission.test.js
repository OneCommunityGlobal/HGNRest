const {
  NOTES_PERMISSION,
  createProfileNotesPermissionCheck,
} = require('../../utilities/profileNotesPermission');
const { PROTECTED_EMAIL_ACCOUNT, ALLOWED_EMAIL_ACCOUNT } = require('../../utilities/constants');

const subject = { email: 'subject@example.test' };

function setup(permissions = [NOTES_PERMISSION]) {
  return createProfileNotesPermissionCheck({
    findOne: () => ({ select: () => ({ lean: async () => ({ permissions }) }) }),
  });
}

test.each(['Owner', 'Administrator', 'Manager'])('honors the role grant for %s', async (role) => {
  await expect(setup()({ role }, subject)).resolves.toBe(true);
});

test('rejects individual-only grants while their scope is pending', async () => {
  const actor = { role: 'Mentor', permissions: { frontPermissions: [NOTES_PERMISSION] } };
  await expect(setup()(actor, subject)).resolves.toBe(false);
});

test('honors an individual removal and a removed role grant', async () => {
  const actor = { role: 'Manager', permissions: { removedDefaultPermissions: [NOTES_PERMISSION] } };
  await expect(setup()(actor, subject)).resolves.toBe(false);
  await expect(setup([])({ role: 'Manager' }, subject)).resolves.toBe(false);
});

test('restricts protected profiles to approved accounts', async () => {
  const protectedSubject = { email: PROTECTED_EMAIL_ACCOUNT[0] };
  await expect(setup()({ role: 'Owner', email: subject.email }, protectedSubject)).resolves.toBe(
    false,
  );
  await expect(
    setup()({ role: 'Owner', email: ALLOWED_EMAIL_ACCOUNT[0] }, protectedSubject),
  ).resolves.toBe(true);
});
