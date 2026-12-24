const {
  NOTES_PERMISSION,
  createProfileNotesPermissionCheck,
} = require('../../utilities/profileNotesPermission');
const { PROTECTED_EMAIL_ACCOUNT, ALLOWED_EMAIL_ACCOUNT } = require('../../utilities/constants');

const subject = { _id: 'subject-id', role: 'Volunteer', email: 'subject@example.test' };

function setup(permissions = [NOTES_PERMISSION, 'getUserProfiles', 'getReporteesLimitRoles']) {
  return createProfileNotesPermissionCheck(
    { findOne: () => ({ select: () => ({ lean: async () => ({ permissions }) }) }) },
    async () => ({ myteam: [{ _id: subject._id }] }),
  );
}

test.each(['Owner', 'Administrator', 'Manager'])('honors the role grant for %s', async (role) => {
  await expect(setup()({ role }, subject)).resolves.toBe(true);
});

test('an individual grant also requires existing profile access', async () => {
  const actor = { role: 'Mentor', permissions: { frontPermissions: [NOTES_PERMISSION] } };
  await expect(setup([])(actor, subject)).resolves.toBe(false);
  await expect(setup(['getUserProfiles'])(actor, subject)).resolves.toBe(true);
  await expect(setup([])(actor, subject, true)).resolves.toBe(true);
});

test('honors an individual removal and a removed role grant', async () => {
  const actor = { role: 'Manager', permissions: { removedDefaultPermissions: [NOTES_PERMISSION] } };
  await expect(setup()(actor, subject)).resolves.toBe(false);
  await expect(setup([])({ role: 'Manager' }, subject)).resolves.toBe(false);
});

test('restricts protected profiles to approved accounts', async () => {
  const protectedSubject = { ...subject, email: PROTECTED_EMAIL_ACCOUNT[0] };
  await expect(setup()({ role: 'Manager', email: subject.email }, protectedSubject)).resolves.toBe(
    false,
  );
  await expect(
    setup()({ role: 'Manager', email: ALLOWED_EMAIL_ACCOUNT[0] }, protectedSubject),
  ).resolves.toBe(true);
});

test('Managers cannot access Notes for an unrelated or role-restricted profile', async () => {
  const manager = { role: 'Manager' };
  await expect(setup()(manager, { ...subject, _id: 'unrelated' })).resolves.toBe(false);
  await expect(setup()(manager, { ...subject, role: 'Administrator' })).resolves.toBe(false);
});
