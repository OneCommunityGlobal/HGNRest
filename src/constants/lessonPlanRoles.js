// Educators and Managers can only work on lesson plans they created.
const OWN_LESSON_PLAN_ROLES = ['Educator', 'Manager'];

// Administrators and Owners can work on any lesson plan.
const LESSON_PLAN_ROLES = [...OWN_LESSON_PLAN_ROLES, 'Administrator', 'Owner'];

const canOnlyUseOwnLessonPlans = (role) => OWN_LESSON_PLAN_ROLES.includes(role);

module.exports = { LESSON_PLAN_ROLES, OWN_LESSON_PLAN_ROLES, canOnlyUseOwnLessonPlans };
