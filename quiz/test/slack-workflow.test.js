const test = require('node:test');
const assert = require('node:assert');
const { load, parse } = require('./mini-sheets');

function build(bankSize = 9, standardSize = 5) {
  const app = load();
  app.context.setup();
  const questions = (prefix, n) => Array.from({ length: n }, (_, i) =>
    [`${prefix} ${i + 1}?`, `right ${i}`, `wrong a ${i}`, `wrong b ${i}`, `wrong c ${i}`, i === 0 ? 'slide 4' : '']);
  questions('Bank', bankSize).forEach((r) => app.book.getSheetByName('Question Bank').appendRow(r));
  questions('Standard', standardSize).forEach((r) => app.book.getSheetByName('Standard Quiz').appendRow(r));
  app.context.buildQuizzes();
  return app;
}

function rows(app, tab) {
  const [headers, ...body] = app.book.getSheetByName(tab).getDataRange().getDisplayValues();
  return body.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i]])));
}

const find = (app, tab, email) => rows(app, tab).filter((r) => r.Email === email);
const today = (app) => rows(app, 'Today')[0];
const wrong = (key) => [...key].map((l) => (l === 'A' ? 'B' : 'A'));

// What the workflow's "Add to spreadsheet" steps write.
const slack = {
  started(app, email, location = 'SF') {
    app.book.getSheetByName('Started').appendRow([today(app).Date, email, location]);
  },
  quiz1(app, email, correct) {
    const t = today(app);
    const answers = [...t['Answer Key']].map((l, i) => (i < correct ? l : wrong(l)[0]));
    app.book.getSheetByName('Answers').appendRow([t.Date, t.Set, email, ...answers, t['Answer Key']]);
  },
  quiz2(app, email, correct) {
    const t = today(app);
    const answers = [...t['Standard Key']].map((l, i) => (i < correct ? l : wrong(l)[0]));
    app.book.getSheetByName('Quiz 2 Answers').appendRow([t.Date, email, t['Standard Key'], ...answers]);
  },
};

test('every formula can be read', () => {
  const app = build();
  for (const sheet of app.book.sheets.values()) {
    for (const row of sheet.cells) {
      for (const cell of row ?? []) {
        if (typeof cell === 'string' && cell.startsWith('=')) parse(cell);
      }
    }
  }
});

test('the bank is split into one set of three per day', () => {
  const app = build(10);
  const days = rows(app, 'Days').filter((d) => d.Set);
  assert.strictEqual(days.length, 3);
  const text = days.flatMap((d) => [d['Question 1'], d['Question 2'], d['Question 3']]);
  assert.strictEqual(new Set(text.map((t) => t.split('\n')[0].slice(3))).size, 9);
  for (const day of days) {
    [...day['Answer Key']].forEach((letter, i) => {
      assert.match(day[`Question ${i + 1}`], new RegExp(`\\n${letter}\\) right `));
    });
  }
  assert.match(app.alerts.at(-1), /3 days of questions and a 5-question second quiz/);
});

const dayQuestions = (app) => rows(app, 'Days').filter((d) => d.Set).map((d) =>
  [d['Question 1'], d['Question 2'], d['Question 3']].map((t) => t.split('\n')[0].slice(3)));

test('90 questions make a 30-day cycle in bank order', () => {
  const app = build(90);
  assert.strictEqual(dayQuestions(app).length, 30);
  assert.deepStrictEqual(dayQuestions(app)[0], ['Bank 1?', 'Bank 2?', 'Bank 3?']);
  assert.deepStrictEqual(dayQuestions(app)[29], ['Bank 88?', 'Bank 89?', 'Bank 90?']);
  const setOn = (days) => {
    app.book.now = new Date(Date.now() + days * 86400000);
    return today(app).Set;
  };
  assert.deepStrictEqual([0, 29, 30, 60].map(setOn), ['1', '30', '1', '1']);
});

test('a bigger bank still gives 30 days, and a smaller one says what is missing', () => {
  const big = build(100);
  assert.strictEqual(dayQuestions(big).length, 30);
  assert.match(big.alerts.at(-1), /Only the first 90 questions/);
  assert.match(build(84).alerts.at(-1), /28 days .* Add 6 more questions to reach 30 days/);
});

test('rebuilding keeps each question on its day', () => {
  const app = build(9);
  const before = dayQuestions(app);
  app.context.buildQuizzes();
  assert.deepStrictEqual(dayQuestions(app), before);
});

test('the day’s set advances daily and starts over at the end', () => {
  const app = build(9);
  const setOn = (days) => {
    app.book.now = new Date(Date.now() + days * 86400000);
    return today(app).Set;
  };
  assert.deepStrictEqual([0, 1, 2, 3].map(setOn), ['1', '2', '3', '1']);
});

for (const [correct, result] of [[3, 'PASS'], [2, 'PASS'], [1, 'QUIZ2'], [0, 'QUIZ2']]) {
  test(`${correct}/3 gives ${result} and feedback for each miss`, () => {
    const app = build();
    slack.started(app, 'a@x.com');
    slack.quiz1(app, 'a@x.com', correct);
    const [mark] = find(app, 'Marks', 'a@x.com');
    assert.strictEqual(mark.Score, `${correct}/3`);
    assert.strictEqual(mark.Result, result);
    assert.strictEqual(mark.Feedback.split('Missed: ').length - 1, 3 - correct);
    assert.strictEqual(find(app, 'Log', 'a@x.com')[0].Flagged, result === 'PASS' ? 'NO' : 'YES');
  });
}

test('feedback names the study place, or the default one', () => {
  const app = build(3);
  slack.quiz1(app, 'a@x.com', 0);
  const feedback = find(app, 'Marks', 'a@x.com')[0].Feedback;
  assert.match(feedback, /Review: slide 4/);
  assert.match(feedback, /Review: the training deck for this topic/);
});

for (const [correct, result] of [[3, 'FAIL'], [4, 'PASS']]) {
  test(`${correct}/5 on the second quiz is ${result}`, () => {
    const app = build();
    slack.started(app, 'a@x.com');
    slack.quiz1(app, 'a@x.com', 0);
    slack.quiz2(app, 'a@x.com', correct);
    const [mark] = find(app, 'Marks 2', 'a@x.com');
    assert.strictEqual(mark.Score, `${correct}/5`);
    assert.strictEqual(mark.Result, result);
    assert.strictEqual(mark.Feedback.split('Missed: ').length - 1, 5 - correct);
    const [log] = find(app, 'Log', 'a@x.com');
    assert.strictEqual(log['Quiz 2'], `${correct}/5`);
    assert.strictEqual(log.Flagged, result === 'PASS' ? 'NO' : 'YES');
  });
}

test('being sent the questions and never answering is flagged as 0', () => {
  const app = build();
  slack.started(app, 'quit@x.com', 'LV');
  const [log] = find(app, 'Log', 'quit@x.com');
  assert.deepStrictEqual(
    [log.Location, log['Quiz 1'], log['Quiz 2'], log.Flagged],
    ['LV', '0/3', '0/5', 'YES']);
});

test('the workflow reads the newest attempt, but a retake does not clear the flag', () => {
  const app = build();
  slack.started(app, 'a@x.com');
  slack.quiz1(app, 'a@x.com', 0);
  slack.started(app, 'a@x.com');
  slack.quiz1(app, 'a@x.com', 3);
  const marks = find(app, 'Marks', 'a@x.com');
  assert.strictEqual(marks.length, 1);
  assert.strictEqual(marks[0].Score, '3/3');
  const logs = find(app, 'Log', 'a@x.com');
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].Flagged, 'YES');
});

test('answering on a second try does not clear an unanswered first one', () => {
  const app = build();
  slack.started(app, 'a@x.com');
  slack.started(app, 'a@x.com');
  slack.quiz1(app, 'a@x.com', 3);
  const [log] = find(app, 'Log', 'a@x.com');
  assert.deepStrictEqual([log['Quiz 1'], log.Flagged], ['3/3', 'YES']);
});

test('deleting a submission does not break the other rows', () => {
  const app = build();
  slack.quiz1(app, 'a@x.com', 3);
  slack.quiz1(app, 'b@x.com', 1);
  app.book.getSheetByName('Answers').deleteRow(2);
  assert.strictEqual(find(app, 'Marks', 'a@x.com').length, 0);
  assert.strictEqual(find(app, 'Marks', 'b@x.com')[0].Score, '1/3');
});

test('the built-in self-test passes and cleans up after itself', () => {
  const app = build();
  slack.started(app, 'real@x.com');
  app.context.testSheet();
  assert.strictEqual(app.alerts.at(-1), 'All checks passed.');
  assert.strictEqual(app.book.getSheetByName('Started').getLastRow(), 2);
  assert.strictEqual(app.book.getSheetByName('Answers').getLastRow(), 1);
  assert.strictEqual(app.book.getSheetByName('Quiz 2 Answers').getLastRow(), 1);
});

test('the self-test reports a broken formula', () => {
  const app = build();
  app.book.getSheetByName('Marks').getRange(2, 3, 30, 1).setValue('');
  app.context.testSheet();
  assert.match(app.alerts.at(-1), /Problems found:\nMarks > Result/);
});

test('the second quiz keeps the same letters when rebuilt', () => {
  const app = build();
  const before = rows(app, 'Standard Form').map((r) => r.Correct).join('');
  app.context.buildQuizzes();
  assert.strictEqual(rows(app, 'Standard Form').map((r) => r.Correct).join(''), before);
});

test('the log shows the time once the timer has run', () => {
  const app = build();
  slack.started(app, 'a@x.com');
  assert.strictEqual(find(app, 'Log', 'a@x.com')[0].Date, today(app).Date);
  app.context.stampTimes();
  assert.match(find(app, 'Log', 'a@x.com')[0].Date, /^\d{4}-\d\d-\d\d \d{1,2}:\d\d (am|pm)$/);
});

test('the timer replaces the dates Slack wrote, so Log finds the answers', () => {
  const app = build();
  slack.started(app, 'a@x.com');
  slack.quiz1(app, 'a@x.com', 3);
  app.book.getSheetByName('Started').getRange(2, 1).setValue(46387);
  app.book.getSheetByName('Answers').getRange(2, 1).setValue(1798717834);
  assert.strictEqual(find(app, 'Log', 'a@x.com')[0]['Quiz 1'], '0/3');
  app.context.stampTimes();
  const [log] = find(app, 'Log', 'a@x.com');
  assert.strictEqual(log.Date.split(' ')[0], today(app).Date);
  assert.strictEqual(find(app, 'Marks', 'a@x.com')[0].Date, today(app).Date);
  assert.deepStrictEqual([log['Quiz 1'], log.Flagged], ['3/3', 'NO']);
});

test('the timer leaves a recorded time alone', () => {
  const app = build();
  slack.started(app, 'a@x.com');
  app.book.getSheetByName('Started').getRange(2, 4).setValue(new Date(2026, 0, 1, 7, 5));
  app.context.stampTimes();
  assert.match(find(app, 'Log', 'a@x.com')[0].Date, / 7:05 am$/);
});

test('setup marks older rows instead of giving them the wrong time, and starts one timer', () => {
  const app = build();
  slack.started(app, 'a@x.com');
  app.context.setup();
  assert.match(find(app, 'Log', 'a@x.com')[0].Date, / not recorded$/);
  assert.strictEqual(app.triggers.length, 1);
});

test('setting up again keeps questions and submissions', () => {
  const app = build();
  slack.quiz1(app, 'a@x.com', 2);
  app.context.setup();
  assert.strictEqual(app.book.getSheetByName('Question Bank').getLastRow(), 10);
  assert.strictEqual(find(app, 'Marks', 'a@x.com')[0].Score, '2/3');
});
