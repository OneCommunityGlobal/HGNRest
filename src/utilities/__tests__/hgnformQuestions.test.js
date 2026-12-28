// hgnFormController serves this list as the HGN form, and getSkillsList picks the skill
// questions. Each test loads a fresh copy so changes made by one test can't leak into another.
const loadQuestions = () => {
  let questions;
  jest.isolateModules(() => {
    questions = require('../hgnformQuestions');
  });
  return questions;
};

const SKILL_TITLES = ['frontend', 'backend'];

describe('hgnformQuestions', () => {
  describe('question list', () => {
    const questions = loadQuestions();

    it('exports the questions as an array, with getSkillsList attached', () => {
      expect(Array.isArray(questions)).toBe(true);
      expect(questions.length).toBeGreaterThan(0);
      expect(typeof questions.getSkillsList).toBe('function');
    });

    it('gives every question a title, subject, text and page', () => {
      questions.forEach((question) => {
        expect(question).toEqual(
          expect.objectContaining({
            title: expect.any(String),
            subject: expect.any(String),
            text: expect.any(String),
            page: expect.any(String),
          }),
        );
        expect(question.text.trim()).not.toBe('');
      });
    });

    it('has no duplicate subject inside the same section', () => {
      const keys = questions.map((q) => `${q.title}:${q.subject.toLowerCase()}`);
      expect(new Set(keys).size).toBe(keys.length);
    });

    it('starts with the user info fields on page 1', () => {
      const userInfo = questions.filter((q) => q.title === 'user_info');
      expect(userInfo.map((q) => q.subject)).toEqual(['name', 'email', 'github', 'slack']);
      userInfo.forEach((q) => expect(q.page).toBe('1'));
    });

    it('numbers the questions of each section 1, 2, 3… in order', () => {
      const numbered = questions.filter((q) => q.qno !== undefined);
      const bySection = numbered.reduce((sections, q) => {
        sections[q.title] = [...(sections[q.title] || []), q.qno];
        return sections;
      }, {});

      expect(Object.keys(bySection)).toContain('general');
      Object.values(bySection).forEach((numbers) => {
        expect(numbers).toEqual(numbers.map((_, index) => index + 1));
      });
    });

    it('has an "overall" question in both skill sections', () => {
      SKILL_TITLES.forEach((title) => {
        const overall = questions.filter(
          (q) => q.title === title && q.subject.trim().toLowerCase() === 'overall',
        );
        expect(overall).toHaveLength(1);
      });
    });
  });

  describe('getSkillsList', () => {
    it('returns only frontend and backend questions', () => {
      const questions = loadQuestions();
      const skills = questions.getSkillsList();

      expect(skills.length).toBeGreaterThan(0);
      skills.forEach((q) => expect(SKILL_TITLES).toContain(q.title));
    });

    it('leaves out the "overall" questions whatever their case', () => {
      const questions = loadQuestions();
      const subjects = questions.getSkillsList().map((q) => q.subject.toLowerCase());

      expect(subjects).not.toContain('overall');
    });

    it('returns every other frontend and backend question, in list order', () => {
      const questions = loadQuestions();
      const expected = questions.filter(
        (q) => SKILL_TITLES.includes(q.title) && q.subject.trim().toLowerCase() !== 'overall',
      );

      expect(questions.getSkillsList()).toEqual(expected);
    });

    it('includes well-known skills from both sections', () => {
      const questions = loadQuestions();
      const skills = questions.getSkillsList().map((q) => `${q.title}:${q.subject}`);

      expect(skills).toEqual(expect.arrayContaining(['frontend:React', 'backend:MongoDB']));
    });

    it('returns the same question objects, not copies', () => {
      const questions = loadQuestions();
      const [firstSkill] = questions.getSkillsList();

      expect(questions).toContain(firstSkill);
    });

    it('does not change the question list', () => {
      const questions = loadQuestions();
      const before = JSON.parse(JSON.stringify(questions));

      questions.getSkillsList();

      expect(JSON.parse(JSON.stringify(questions))).toEqual(before);
    });

    it('ignores spaces and case around "overall"', () => {
      const questions = loadQuestions();
      questions.push(
        { title: 'frontend', subject: '  OVERALL ', text: 'Padded overall', page: '3' },
        { title: 'backend', subject: 'Overall\t', text: 'Tabbed overall', page: '4' },
      );

      const texts = questions.getSkillsList().map((q) => q.text);

      expect(texts).not.toContain('Padded overall');
      expect(texts).not.toContain('Tabbed overall');
    });

    it('picks up skill questions added to the list later', () => {
      const questions = loadQuestions();
      const added = { title: 'backend', subject: 'GraphQL', text: 'GraphQL', page: '4' };
      questions.push(added);

      expect(questions.getSkillsList()).toContain(added);
    });

    it('skips questions from other sections even if their subject looks like a skill', () => {
      const questions = loadQuestions();
      const other = { title: 'followup', subject: 'React', text: 'Follow-up React', page: '5' };
      questions.push(other);

      expect(questions.getSkillsList()).not.toContain(other);
    });

    it('returns an empty list when there are no skill questions', () => {
      const questions = loadQuestions();
      questions.splice(0, questions.length, {
        title: 'general',
        subject: 'hours',
        text: 'Hours',
        page: '2',
      });

      expect(questions.getSkillsList()).toEqual([]);
    });
  });
});
