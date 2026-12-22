const mongoose = require('mongoose');
const BuildingNewLesson = require('../buildingNewLesson');

describe('buildingNewLesson schema', () => {
  it('uses a concise message when lesson content exceeds 500 characters', () => {
    const lesson = new BuildingNewLesson({
      title: 'Valid lesson title',
      content: 'x'.repeat(501),
      author: new mongoose.Types.ObjectId(),
      tags: ['valid'],
      relatedProject: new mongoose.Types.ObjectId(),
      allowedRoles: 'All',
    });

    const validationError = lesson.validateSync();

    expect(validationError.errors.content.message).toBe(
      'Lesson content must be 500 characters or fewer',
    );
  });
});
