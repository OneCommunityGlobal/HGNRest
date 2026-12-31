const {
  NOTES_PERMISSION,
  DELETE_NOTES_PERMISSION,
  createProfileNotesDeletionCheck,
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
  await expect(setup()({ role, email: 'actor@example.test' }, subject)).resolves.toBe(true);
});

test('an individual grant also requires existing profile access', async () => {
  const actor = {
    role: 'Mentor',
    email: 'mentor@example.test',
    permissions: { frontPermissions: [NOTES_PERMISSION] },
  };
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
  const manager = { role: 'Manager', email: 'manager@example.test' };
  await expect(setup()(manager, { ...subject, _id: 'unrelated' })).resolves.toBe(false);
  await expect(setup()(manager, { ...subject, role: 'Administrator' })).resolves.toBe(false);
});

test('denies scoped access when a protected-profile identity cannot be determined', async () => {
  const manager = { role: 'Manager', email: 'manager@example.test' };
  await expect(setup()(manager, { ...subject, email: undefined })).resolves.toBe(false);
  await expect(setup()({ ...manager, email: undefined }, subject)).resolves.toBe(false);
});

test('an individual grant takes precedence over removal of the role default', async () => {
  const manager = {
    role: 'Manager',
    email: 'manager@example.test',
    permissions: {
      frontPermissions: [NOTES_PERMISSION],
      removedDefaultPermissions: [NOTES_PERMISSION],
    },
  };
  await expect(setup()(manager, subject)).resolves.toBe(true);
});

test('deletion grants respect role revocation, individual overrides, and reportee scope', async () => {
  const canDelete = createProfileNotesDeletionCheck(
    { findOne: () => ({ select: () => ({ lean: async () => ({ permissions: [] }) }) }) },
    async () => ({ myteam: [{ _id: subject._id }] }),
  );
  const mentor = {
    role: 'Mentor',
    email: 'mentor@example.test',
    permissions: { frontPermissions: [DELETE_NOTES_PERMISSION, 'getReporteesLimitRoles'] },
  };
  await expect(canDelete(mentor, subject)).resolves.toBe(true);
  await expect(canDelete(mentor, { ...subject, _id: 'unrelated' })).resolves.toBe(false);
  await expect(canDelete({ ...mentor, permissions: {} }, subject)).resolves.toBe(false);
  const owner = { role: 'Owner', email: 'owner@example.test' };
  await expect(canDelete(owner, subject)).resolves.toBe(false);
  await expect(canDelete({ ...owner, permissions: mentor.permissions }, subject)).resolves.toBe(
    true,
  );
});
