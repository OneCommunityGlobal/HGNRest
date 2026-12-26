const {
  validateCreateBadge,
  validateUpdateBadge,
  validateAwardBadge,
  validateRevokeBadge,
  validateBadgeQuery,
  validateReason,
  validateDeleteBadge,
} = require('../educationPortal/badgeValidation');

const MONGO_ID = '507f1f77bcf86cd799439011';
const OTHER_MONGO_ID = '507f191e810c19729de860ea';

// Runs every validator in order, then the final handleValidationErrors handler with fresh mocks.
const run = async (chain, req) => {
  const validators = chain.slice(0, -1);
  const handler = chain[chain.length - 1];
  await validators.reduce((prev, mw) => prev.then(() => mw(req, {}, () => {})), Promise.resolve());
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  handler(req, res, next);
  return { res, next };
};

const runBody = (chain, body) => run(chain, { body, query: {} });
const runQuery = (chain, query) => run(chain, { body: {}, query });

const expectPass = ({ res, next }) => {
  expect(next).toHaveBeenCalledTimes(1);
  expect(next).toHaveBeenCalledWith();
  expect(res.status).not.toHaveBeenCalled();
  expect(res.json).not.toHaveBeenCalled();
};

const expectFail = ({ res, next }, field, message) => {
  expect(next).not.toHaveBeenCalled();
  expect(res.status).toHaveBeenCalledWith(400);
  const payload = res.json.mock.calls[0][0];
  expect(payload).toEqual({
    success: false,
    message: 'Validation failed',
    errors: expect.any(Array),
  });
  payload.errors.forEach((err) => expect(Object.keys(err).sort()).toEqual(['field', 'message']));
  expect(payload.errors).toContainEqual({ field, message });
};

describe('badgeValidation middleware', () => {
  test('exports every validator chain ending with the error handler', () => {
    [
      validateCreateBadge,
      validateUpdateBadge,
      validateAwardBadge,
      validateRevokeBadge,
      validateBadgeQuery,
      validateReason,
      validateDeleteBadge,
    ].forEach((chain) => {
      expect(Array.isArray(chain)).toBe(true);
      expect(typeof chain[chain.length - 1]).toBe('function');
      expect(chain[chain.length - 1].length).toBe(3);
    });
  });

  describe('validateCreateBadge', () => {
    const valid = {
      name: 'Capstone_Hero-1',
      description: 'Awarded for completing the capstone project',
      image_url: 'https://example.com/badge.png',
    };

    test('calls next for a valid body with only required fields', async () => {
      expectPass(await runBody(validateCreateBadge, { ...valid }));
    });

    test('calls next for a valid body with all optional fields', async () => {
      expectPass(
        await runBody(validateCreateBadge, {
          ...valid,
          category: 'milestone',
          points: 10000,
          criteria: { lessons: 5 },
        }),
      );
    });

    test('trims name, description and image_url', async () => {
      const body = { ...valid, name: '  Hero  ', image_url: ' https://example.com/a.png ' };
      expectPass(await runBody(validateCreateBadge, body));
      expect(body.name).toBe('Hero');
      expect(body.image_url).toBe('https://example.com/a.png');
    });

    test('returns every error when the body is empty', async () => {
      const result = await runBody(validateCreateBadge, {});
      expectFail(result, 'name', 'Badge name is required');
      expectFail(result, 'description', 'Description is required');
      expectFail(result, 'image_url', 'Image URL is required');
    });

    test.each([
      ['name', '   ', 'Badge name is required'],
      ['name', 'A', 'Badge name must be between 2 and 100 characters'],
      ['name', 'a'.repeat(101), 'Badge name must be between 2 and 100 characters'],
      [
        'name',
        'Bad@Name!',
        'Badge name can only contain letters, numbers, spaces, hyphens, and underscores',
      ],
      ['description', '', 'Description is required'],
      ['description', 'too short', 'Description must be between 10 and 500 characters'],
      ['description', 'x'.repeat(501), 'Description must be between 10 and 500 characters'],
      ['image_url', '', 'Image URL is required'],
      ['image_url', 'not a url', 'Must be a valid URL'],
      [
        'category',
        'unknown',
        'Invalid category. Must be one of: capstone, lesson_completion, achievement, milestone',
      ],
      ['points', -1, 'Points must be a number between 0 and 10000'],
      ['points', 10001, 'Points must be a number between 0 and 10000'],
      ['points', 'ten', 'Points must be a number between 0 and 10000'],
      ['criteria', 'not-an-object', 'Criteria must be an object'],
      ['criteria', ['a'], 'Criteria must be an object'],
    ])('rejects %s = %p with "%s"', async (field, value, message) => {
      expectFail(await runBody(validateCreateBadge, { ...valid, [field]: value }), field, message);
    });

    test.each(['capstone', 'lesson_completion', 'achievement', 'milestone'])(
      'accepts category %s',
      async (category) => {
        expectPass(await runBody(validateCreateBadge, { ...valid, category }));
      },
    );
  });

  describe('validateUpdateBadge', () => {
    test('calls next with only badge_id', async () => {
      expectPass(await runBody(validateUpdateBadge, { badge_id: MONGO_ID }));
    });

    test('calls next with all optional fields valid', async () => {
      expectPass(
        await runBody(validateUpdateBadge, {
          badge_id: MONGO_ID,
          name: 'New Name',
          description: 'A brand new description',
          image_url: 'http://example.com/new.png',
          category: 'achievement',
          is_active: false,
          points: 0,
        }),
      );
    });

    test.each([
      ['badge_id', undefined, 'Badge ID is required'],
      ['badge_id', '', 'Badge ID is required'],
      ['badge_id', 'abc123', 'Invalid badge ID format'],
      ['name', 'A', 'Badge name must be between 2 and 100 characters'],
      [
        'name',
        'Name#1',
        'Badge name can only contain letters, numbers, spaces, hyphens, and underscores',
      ],
      ['description', 'short', 'Description must be between 10 and 500 characters'],
      ['image_url', 'ftp//bad', 'Must be a valid URL'],
      ['category', 'gold', 'Invalid category'],
      ['is_active', 'yes', 'is_active must be a boolean'],
      ['points', 20000, 'Points must be a number between 0 and 10000'],
    ])('rejects %s = %p with "%s"', async (field, value, message) => {
      const body = { badge_id: MONGO_ID, [field]: value };
      if (value === undefined) delete body[field];
      expectFail(await runBody(validateUpdateBadge, body), field, message);
    });
  });

  describe('validateAwardBadge', () => {
    const valid = { student_id: MONGO_ID, badge_id: OTHER_MONGO_ID };

    test('calls next with required ids only', async () => {
      expectPass(await runBody(validateAwardBadge, { ...valid }));
    });

    test.each(['capstone_completion', 'lesson_completion', 'manual_award', 'milestone'])(
      'calls next with reason %s and metadata',
      async (reason) => {
        expectPass(await runBody(validateAwardBadge, { ...valid, reason, metadata: { by: 'x' } }));
      },
    );

    test.each([
      ['student_id', '', 'Student ID is required'],
      ['student_id', 'nope', 'Invalid student ID format'],
      ['badge_id', '', 'Badge ID is required'],
      ['badge_id', '123', 'Invalid badge ID format'],
      ['reason', 'because', 'Invalid reason'],
      ['metadata', 42, 'Metadata must be an object'],
    ])('rejects %s = %p with "%s"', async (field, value, message) => {
      expectFail(await runBody(validateAwardBadge, { ...valid, [field]: value }), field, message);
    });

    test('reports both missing ids', async () => {
      const result = await runBody(validateAwardBadge, {});
      expectFail(result, 'student_id', 'Student ID is required');
      expectFail(result, 'badge_id', 'Badge ID is required');
    });
  });

  describe('validateRevokeBadge', () => {
    test('calls next without revoke_reason', async () => {
      expectPass(await runBody(validateRevokeBadge, { student_badge_id: MONGO_ID }));
    });

    test('calls next with a 200-character revoke_reason after trimming', async () => {
      const body = { student_badge_id: MONGO_ID, revoke_reason: `  ${'r'.repeat(200)}  ` };
      expectPass(await runBody(validateRevokeBadge, body));
      expect(body.revoke_reason).toHaveLength(200);
    });

    test.each([
      ['student_badge_id', '', 'Student badge ID is required'],
      ['student_badge_id', 'xyz', 'Invalid student badge ID format'],
      ['revoke_reason', 'r'.repeat(201), 'Revoke reason must not exceed 200 characters'],
    ])('rejects %s = %p with "%s"', async (field, value, message) => {
      const body = { student_badge_id: MONGO_ID, [field]: value };
      expectFail(await runBody(validateRevokeBadge, body), field, message);
    });
  });

  describe('validateBadgeQuery', () => {
    test('calls next with no query params', async () => {
      expectPass(await runQuery(validateBadgeQuery, {}));
    });

    test('calls next with valid query params', async () => {
      expectPass(
        await runQuery(validateBadgeQuery, {
          page: '2',
          limit: '100',
          category: 'capstone',
          is_active: 'true',
        }),
      );
    });

    test.each([
      ['page', '0', 'Page must be a positive integer'],
      ['page', 'first', 'Page must be a positive integer'],
      ['limit', '0', 'Limit must be between 1 and 100'],
      ['limit', '101', 'Limit must be between 1 and 100'],
      ['category', 'bronze', 'Invalid category'],
      ['is_active', 'maybe', 'is_active must be a boolean'],
    ])('rejects %s = %p with "%s"', async (field, value, message) => {
      expectFail(await runQuery(validateBadgeQuery, { [field]: value }), field, message);
    });

    test('ignores invalid values in the body', async () => {
      expectPass(await run(validateBadgeQuery, { body: { page: '0' }, query: {} }));
    });
  });

  describe('validateReason', () => {
    test.each(['capstone_completion', 'lesson_completion', 'manual_award', 'milestone'])(
      'calls next for reason %s',
      async (reason) => {
        expectPass(await runBody(validateReason, { reason }));
      },
    );

    test.each([
      [undefined, 'Reason is required'],
      ['', 'Reason is required'],
      ['achievement', 'Invalid reason parameter'],
    ])('rejects reason %p with "%s"', async (reason, message) => {
      const body = reason === undefined ? {} : { reason };
      expectFail(await runBody(validateReason, body), 'reason', message);
    });
  });

  describe('validateDeleteBadge', () => {
    test('calls next for a valid badge_id', async () => {
      expectPass(await runBody(validateDeleteBadge, { badge_id: MONGO_ID }));
    });

    test.each([
      [undefined, 'Badge ID is required'],
      ['', 'Badge ID is required'],
      ['not-a-mongo-id', 'Invalid badge ID format'],
    ])('rejects badge_id %p with "%s"', async (badgeId, message) => {
      const body = badgeId === undefined ? {} : { badge_id: badgeId };
      expectFail(await runBody(validateDeleteBadge, body), 'badge_id', message);
    });
  });
});
