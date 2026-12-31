// Run with: node --test quiz/test/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./fake-apps-script');

function open(app, loc) {
  const html = app.context.doGet(loc && { parameter: { loc } }).html;
  return JSON.parse(html.match(/const initial = (.*);\n/)[1]);
}

function setup() {
  const app = load();
  app.context.setup();
  return app;
}

function row(app, index = 1) {
  const [headers, ...rows] = app.sheets.get('Results').rows;
  return Object.fromEntries(headers.map((h, i) => [h, rows[index - 1][i]]));
}

// Every sample question has "Right answer" as its correct option.
function answers(questions, correct) {
  return questions.map((q, i) => {
    const right = q.options.indexOf('Right answer');
    return i < correct ? right : (right + 1) % q.options.length;
  });
}

test('opening the page alone records zero scores and a flag', () => {
  const app = setup();
  const page = open(app);
  assert.strictEqual(page.questions.length, 3);
  assert.strictEqual(new Set(page.questions.map((q) => q.question)).size, 3);
  assert.strictEqual(row(app).Email, 'driver@example.com');
  assert.strictEqual(row(app)['Quiz 1 Score'], '0/3');
  assert.strictEqual(row(app)['Quiz 2 Score'], '0/5');
  assert.strictEqual(row(app).Flagged, 'YES');
  assert.strictEqual(app.sheets.get('Results').formats['2,4'], '@');
});

test('correct answers are never sent to the page', () => {
  const app = setup();
  for (const q of open(app).questions) {
    assert.deepStrictEqual(Object.keys(q), ['question', 'options']);
  }
});

for (const correct of [2, 3]) {
  test(`${correct}/3 passes and clears the flag`, () => {
    const app = setup();
    const page = open(app);
    const result = app.context.submitQuiz(page.attemptId, 1, answers(page.questions, correct));
    assert.strictEqual(result.next, null);
    assert.strictEqual(row(app)['Quiz 1 Score'], `${correct}/3`);
    assert.strictEqual(row(app)['Quiz 2 Score'], 'N/A');
    assert.strictEqual(row(app).Flagged, 'NO');
  });
}

for (const correct of [0, 1]) {
  test(`${correct}/3 triggers the standard quiz and stays flagged`, () => {
    const app = setup();
    const page = open(app);
    const result = app.context.submitQuiz(page.attemptId, 1, answers(page.questions, correct));
    assert.strictEqual(result.next.length, 5);
    assert.strictEqual(row(app)['Quiz 2 Score'], '0/5');
    assert.strictEqual(row(app).Flagged, 'YES');
  });
}

for (const [correct, flagged] of [[3, 'YES'], [4, 'NO']]) {
  test(`${correct}/5 on the standard quiz gives Flagged = ${flagged}`, () => {
    const app = setup();
    const page = open(app);
    const first = app.context.submitQuiz(page.attemptId, 1, answers(page.questions, 0));
    app.context.submitQuiz(page.attemptId, 2, answers(first.next, correct));
    assert.strictEqual(row(app)['Quiz 2 Score'], `${correct}/5`);
    assert.strictEqual(row(app).Flagged, flagged);
  });
}

test('a quiz cannot be resubmitted, skipped, or submitted by someone else', () => {
  const app = setup();
  const page = open(app);
  const wrong = answers(page.questions, 0);
  assert.throws(() => app.context.submitQuiz(page.attemptId, 2, wrong), /already submitted/);
  assert.throws(() => app.context.submitQuiz(page.attemptId, 1, [0]), /every question/);
  assert.throws(() => app.context.submitQuiz('nope', 1, wrong), /not found/);
  app.user.email = 'other@example.com';
  assert.throws(() => app.context.submitQuiz(page.attemptId, 1, wrong), /different account/);
  app.user.email = 'driver@example.com';
  app.context.submitQuiz(page.attemptId, 1, wrong);
  assert.throws(() => app.context.submitQuiz(page.attemptId, 1, wrong), /already submitted/);
});

test('no email means no quiz and no row', () => {
  const app = setup();
  app.user.email = '';
  assert.match(open(app).error, /email/);
  assert.strictEqual(app.sheets.get('Results').getLastRow(), 1);
});

test('keeps recording past the last row of the sheet', () => {
  const app = setup();
  app.sheets.get('Results').maxRows = 1;
  assert.strictEqual(open(app).error, undefined);
});

test('running setup again keeps existing questions', () => {
  const app = setup();
  app.sheets.get('Question Bank').rows[1][0] = 'My real question';
  app.context.setup();
  assert.strictEqual(app.sheets.get('Question Bank').rows[1][0], 'My real question');
});

function flagged(app) {
  const rows = app.sheets.get('Flagged').rows.slice(1);
  return {
    attempts: rows.filter((r) => r[1]).map((r) => r.slice(1, 5)),
    offenders: rows.filter((r) => r[6]).map((r) => r.slice(6, 8)),
  };
}

test('the Flagged tab lists an open attempt and drops it on a pass', () => {
  const app = setup();
  const page = open(app);
  assert.deepStrictEqual(flagged(app).attempts, [['driver@example.com', '0/3', '0/5', 'Quiz 1 not finished']]);
  app.context.submitQuiz(page.attemptId, 1, answers(page.questions, 3));
  assert.deepStrictEqual(flagged(app), { attempts: [], offenders: [] });
});

test('a failed second quiz shows on the Flagged tab', () => {
  const app = setup();
  const page = open(app);
  const first = app.context.submitQuiz(page.attemptId, 1, answers(page.questions, 1));
  app.context.submitQuiz(page.attemptId, 2, answers(first.next, 3));
  assert.deepStrictEqual(flagged(app).attempts, [['driver@example.com', '1/3', '3/5', 'Failed quiz 2']]);
});

test('repeat offenders are counted per person, most flags first', () => {
  const app = setup();
  for (const email of ['once@example.com', 'often@example.com', 'often@example.com']) {
    app.user.email = email;
    open(app);
  }
  assert.deepStrictEqual(flagged(app).offenders, [['often@example.com', 2], ['once@example.com', 1]]);
});

test('a Flagged tab made by hand is filled in without running setup again', () => {
  const app = setup();
  app.sheets.get('Flagged').rows = [['Name', 'Date', 'Score']];
  open(app);
  assert.strictEqual(app.sheets.get('Flagged').rows[0][1], 'Email');
  assert.strictEqual(flagged(app).attempts.length, 1);
});

test('the quiz still works if the Flagged tab cannot be written', () => {
  const app = setup();
  app.sheets.get('Flagged').clearContents = () => { throw new Error('protected'); };
  const page = open(app);
  assert.strictEqual(page.error, undefined);
  assert.strictEqual(app.context.submitQuiz(page.attemptId, 1, answers(page.questions, 3)).score, 3);
});

test('setup hides the two script-only columns', () => {
  assert.deepStrictEqual([...setup().sheets.get('Results').hidden], [1, 12]);
});

// Two locations, each with today's workflow message holding its quiz link.
function slackSetup() {
  const app = setup();
  app.properties.SLACK_BOT_TOKEN = 'xoxb-test';
  app.sheets.get('Slack Locations').rows.push(['SF', 'C1'], ['SF2', 'C1']);
  app.slack.users['driver@example.com'] = 'U123';
  const now = Math.floor(Date.now() / 1000);
  app.slack.messages = [
    { channel: 'C1', ts: `${now - 10}.000200`, bot_id: 'B1', text: 'Daily <https://x/exec?loc=SF2|Quiz>' },
    { channel: 'C1', ts: `${now - 20}.000150`, text: 'pasted by a person https://x/exec?loc=SF' },
    { channel: 'C1', ts: `${now - 30}.000100`, bot_id: 'B1', text: 'Daily <https://x/exec?loc=SF|Quiz>' },
  ];
  return app;
}

const posts = (app) => app.slack.calls.filter((c) => c.method === 'chat.postMessage').map((c) => c.params);

function finish(app, loc, correct = 3) {
  const page = open(app, loc);
  return { page, result: app.context.submitQuiz(page.attemptId, 1, answers(page.questions, correct)) };
}

test('finishing posts in the thread of that location only', () => {
  const app = slackSetup();
  finish(app, 'sf');
  assert.deepStrictEqual(posts(app), [{
    channel: 'C1', thread_ts: app.slack.messages[2].ts, text: '<@U123> completed the quiz.',
  }]);
  assert.strictEqual(row(app).Location, 'SF');
  assert.match(row(app)['Slack Post'], /^Posted C1 /);
});

test('nothing is posted until the second quiz is finished, and the post hides the result', () => {
  const app = slackSetup();
  const { page, result } = finish(app, 'SF', 0);
  assert.strictEqual(posts(app).length, 0);
  app.context.submitQuiz(page.attemptId, 2, answers(result.next, 0));
  assert.deepStrictEqual(posts(app).map((p) => p.text), ['<@U123> completed the quiz.']);
});

test('one post per person per daily thread', () => {
  const app = slackSetup();
  finish(app, 'SF');
  finish(app, 'SF');
  assert.strictEqual(posts(app).length, 1);
  assert.strictEqual(row(app, 2)['Slack Post'], 'Already posted today');
});

test('a link without a known location posts nothing', () => {
  const app = slackSetup();
  finish(app);
  finish(app, '=IMPORTXML("x")');
  assert.strictEqual(app.slack.calls.length, 0);
  assert.strictEqual(row(app, 2).Location, '');
});

test('yesterday\u2019s message is not used', () => {
  const app = slackSetup();
  app.slack.messages[2].ts = `${Math.floor(Date.now() / 1000) - 25 * 3600}.000100`;
  finish(app, 'SF');
  assert.strictEqual(posts(app).length, 0);
  assert.strictEqual(row(app)['Slack Post'], 'No daily message found');
});

test('an unknown Slack email falls back to the email address', () => {
  const app = slackSetup();
  app.slack.users = {};
  finish(app, 'SF');
  assert.strictEqual(posts(app)[0].text, 'driver@example.com completed the quiz.');
});

test('a Slack failure is noted and the quiz still completes', () => {
  const app = slackSetup();
  app.slack.errors['chat.postMessage'] = 'not_in_channel';
  assert.strictEqual(finish(app, 'SF').result.score, 3);
  assert.strictEqual(row(app)['Slack Post'], 'Failed: not_in_channel');
});

test('without a token nothing is sent to Slack', () => {
  const app = slackSetup();
  delete app.properties.SLACK_BOT_TOKEN;
  finish(app, 'SF');
  assert.strictEqual(app.slack.calls.length, 0);
});

test('Test Slack reports each location and posts nothing', () => {
  const app = slackSetup();
  app.slack.messages.shift();
  app.context.testSlack();
  assert.strictEqual(app.alerts[0], [
    'SF: found the daily message',
    'SF2: no workflow message with loc=SF2 in the last 24 hours',
    'Name lookup: working',
  ].join('\n'));
  assert.strictEqual(posts(app).length, 0);
});

test('setup adds the new columns to an existing Results tab', () => {
  const app = setup();
  app.sheets.get('Results').rows[0].length = 12;
  app.context.setup();
  assert.deepStrictEqual(app.sheets.get('Results').rows[0].slice(12), ['Location', 'Slack Post']);
});
