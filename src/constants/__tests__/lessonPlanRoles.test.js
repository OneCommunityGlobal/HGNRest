const {
  LESSON_PLAN_ROLES,
  OWN_LESSON_PLAN_ROLES,
  canOnlyUseOwnLessonPlans,
} = require('../lessonPlanRoles');

describe('lesson plan roles', () => {
  test('lets educators, managers, administrators and owners use lesson plans', () => {
    expect(LESSON_PLAN_ROLES).toEqual(['Educator', 'Manager', 'Administrator', 'Owner']);
    expect(OWN_LESSON_PLAN_ROLES).toEqual(['Educator', 'Manager']);
  });

  test.each([
    ['Educator', true],
    ['Manager', true],
    ['Administrator', false],
    ['Owner', false],
    ['Volunteer', false],
    [undefined, false],
  ])('%s limited to own plans: %s', (role, expected) => {
    expect(canOnlyUseOwnLessonPlans(role)).toBe(expected);
  });
});
