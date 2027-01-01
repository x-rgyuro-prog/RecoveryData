const CONFIG = {
  QUIZ1_SIZE: 3,
  // Quiz 1 scores at or below this send the user to quiz 2.
  QUIZ1_MAX_FAILING_SCORE: 1,
  // Quiz 2 is flagged at or below this fraction correct (0.6 = 3/5 or 6/10).
  QUIZ2_FLAG_AT_OR_BELOW: 0.6,
};

const SHEETS = {
  bank: 'Question Bank',
  standard: 'Standard Quiz',
  results: 'Results',
  flagged: 'Flagged',
  locations: 'Slack Locations',
};

const RESULT_HEADERS = [
  'Attempt ID', 'Email', 'Opened', 'Quiz 1 Score', 'Quiz 1 Answers', 'Quiz 1 Submitted',
  'Quiz 2 Score', 'Quiz 2 Answers', 'Quiz 2 Submitted', 'Status', 'Flagged', 'Answer Key',
  'Location', 'Slack Post',
];

// 1-based column numbers, matching RESULT_HEADERS.
const COL = {
  id: 1, email: 2, opened: 3, q1Score: 4, q1Answers: 5, q1Submitted: 6,
  q2Score: 7, q2Answers: 8, q2Submitted: 9, status: 10, flagged: 11, key: 12,
  location: 13, slack: 14,
};

const FLAGGED_HEADERS = ['Date', 'Email', 'Quiz 1', 'Quiz 2', 'Status'];
const OFFENDER_HEADERS = ['Email', 'Times Flagged', 'Last Flagged'];
// Column G, leaving F blank between the two tables on the Flagged tab.
const OFFENDER_COL = 7;

const STATUS = {
  opened: 'Quiz 1 not finished',
  passed1: 'Passed quiz 1',
  pending2: 'Quiz 2 not finished',
  passed2: 'Passed quiz 2',
  failed2: 'Failed quiz 2',
};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Quiz')
    .addItem('Set up sheets', 'setup')
    .addItem('Refresh flagged list', 'refreshFlagged')
    .addItem('Test Slack', 'testSlack')
    .addToUi();
}

/** Creates any missing tabs without overwriting existing questions or results. */
function setup() {
  const questionHeaders = ['Question', 'Correct Answer', 'Wrong Answer 1', 'Wrong Answer 2', 'Wrong Answer 3'];
  createSheet_(SHEETS.bank, [questionHeaders].concat(sampleRows_('Sample bank question', 6)));
  createSheet_(SHEETS.standard, [questionHeaders].concat(sampleRows_('Sample standard question', 5)));

  createSheet_(SHEETS.locations, [['Location Code', 'Channel ID']]);

  const results = createSheet_(SHEETS.results, [RESULT_HEADERS]);
  // Also adds any columns introduced since the tab was first created.
  results.getRange(1, 1, 1, RESULT_HEADERS.length).setValues([RESULT_HEADERS]).setFontWeight('bold');
  // Both are used by the script only: the row's ID, and the dealt questions with their answers.
  results.hideColumns(COL.id);
  results.hideColumns(COL.key);

  refreshFlagged();
}

/**
 * Rewrites the Flagged tab from Results: every flagged attempt, newest first,
 * and a count per person for spotting repeat offenders.
 */
function refreshFlagged() {
  withLock_(function () {
    const results = getSheet_(SHEETS.results);
    const rows = results.getRange(1, 1, Math.max(results.getLastRow(), 1), COL.flagged).getValues()
      .filter(function (r) { return r[COL.flagged - 1] === 'YES'; })
      .sort(function (a, b) { return b[COL.opened - 1] - a[COL.opened - 1]; });

    const attempts = rows.map(function (r) {
      return [COL.opened, COL.email, COL.q1Score, COL.q2Score, COL.status].map(function (col) { return r[col - 1]; });
    });

    const people = new Map();
    rows.forEach(function (r) {
      const email = r[COL.email - 1];
      // Rows are newest first, so the first one seen is the latest flag.
      if (!people.has(email)) people.set(email, [email, 0, r[COL.opened - 1]]);
      people.get(email)[1]++;
    });
    const offenders = Array.from(people.values()).sort(function (a, b) { return b[1] - a[1]; });

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEETS.flagged) || ss.insertSheet(SHEETS.flagged);
    sheet.clearContents();
    writeTable_(sheet, 1, [FLAGGED_HEADERS].concat(attempts));
    writeTable_(sheet, OFFENDER_COL, [OFFENDER_HEADERS].concat(offenders));
    sheet.getRange('A:A').setNumberFormat('yyyy-mm-dd hh:mm');
    sheet.getRange('I:I').setNumberFormat('yyyy-mm-dd hh:mm');
    sheet.setFrozenRows(1);
    sheet.setColumnWidths(1, OFFENDER_COL + OFFENDER_HEADERS.length - 1, 150);
  });
}

function doGet(e) {
  let data;
  try {
    const location = findLocation_(e && e.parameter && e.parameter.loc);
    data = startAttempt_(currentEmail_(), location ? location.code : '');
  } catch (err) {
    data = { error: err.message };
  }
  const template = HtmlService.createTemplateFromFile('Index');
  template.data = JSON.stringify(data).replace(/</g, '\\u003c');
  return template.evaluate()
    .setTitle('Quiz')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Grades one quiz. Called from the page.
 * @param {string} attemptId
 * @param {number} stage 1 or 2
 * @param {number[]} answers chosen option index for each question
 */
function submitQuiz(attemptId, stage, answers) {
  const email = currentEmail_();
  const outcome = withLock_(function () {
    const sheet = getSheet_(SHEETS.results);
    const row = findAttemptRow_(sheet, attemptId);
    const values = sheet.getRange(row, 1, 1, RESULT_HEADERS.length).getValues()[0];
    if (values[COL.email - 1] !== email) {
      throw new Error('This attempt belongs to a different account.');
    }
    const expected = stage === 1 ? STATUS.opened : STATUS.pending2;
    if ((stage !== 1 && stage !== 2) || values[COL.status - 1] !== expected) {
      throw new Error('This quiz was already submitted.');
    }

    const key = JSON.parse(values[COL.key - 1]);
    const quiz = stage === 1 ? key.quiz1 : key.quiz2;
    const graded = grade_(quiz, answers);
    const set = function (col, value) { sheet.getRange(row, col).setValue(value); };

    if (stage === 1) {
      const failed = graded.score <= CONFIG.QUIZ1_MAX_FAILING_SCORE;
      set(COL.q1Score, graded.score + '/' + quiz.length);
      set(COL.q1Answers, graded.summary);
      set(COL.q1Submitted, new Date());
      set(COL.status, failed ? STATUS.pending2 : STATUS.passed1);
      if (!failed) {
        set(COL.q2Score, 'N/A');
        set(COL.flagged, 'NO');
      }
      return {
        score: graded.score,
        total: quiz.length,
        next: failed ? publicQuestions_(key.quiz2) : null,
      };
    }

    const flag = graded.score / quiz.length <= CONFIG.QUIZ2_FLAG_AT_OR_BELOW;
    set(COL.q2Score, graded.score + '/' + quiz.length);
    set(COL.q2Answers, graded.summary);
    set(COL.q2Submitted, new Date());
    set(COL.status, flag ? STATUS.failed2 : STATUS.passed2);
    set(COL.flagged, flag ? 'YES' : 'NO');
    return { score: graded.score, total: quiz.length, next: null };
  });
  tryRefreshFlagged_();
  if (!outcome.next) {
    tryAnnounce_(attemptId);
  }
  return outcome;
}

/** The attempt is already saved, so a problem with the Flagged tab must not stop the quiz. */
function tryRefreshFlagged_() {
  try {
    refreshFlagged();
  } catch (err) {
    console.error('Could not update the Flagged tab: ' + err.message);
  }
}

/** Records a zero score as soon as the page is opened, then deals the questions. */
function startAttempt_(email, location) {
  const bank = readQuestions_(SHEETS.bank);
  const standard = readQuestions_(SHEETS.standard);
  if (bank.length < CONFIG.QUIZ1_SIZE) {
    throw new Error('The Question Bank needs at least ' + CONFIG.QUIZ1_SIZE + ' complete questions.');
  }
  if (standard.length === 0) {
    throw new Error('The Standard Quiz tab has no complete questions.');
  }

  const key = {
    quiz1: shuffle_(bank).slice(0, CONFIG.QUIZ1_SIZE).map(deal_),
    quiz2: standard.map(deal_),
  };
  const id = Utilities.getUuid();
  const row = [
    id, email, new Date(), '0/' + key.quiz1.length, '', '',
    '0/' + key.quiz2.length, '', '', STATUS.opened, 'YES', JSON.stringify(key),
    location, '',
  ];

  withLock_(function () {
    const sheet = getSheet_(SHEETS.results);
    const next = sheet.getLastRow() + 1;
    if (next > sheet.getMaxRows()) {
      sheet.insertRowsAfter(sheet.getMaxRows(), 500);
    }
    // Plain text, or Sheets turns a score like "1/3" into a date.
    sheet.getRange(next, COL.q1Score).setNumberFormat('@');
    sheet.getRange(next, COL.q2Score).setNumberFormat('@');
    sheet.getRange(next, COL.location).setNumberFormat('@');
    sheet.getRange(next, 1, 1, row.length).setValues([row]);
  });
  tryRefreshFlagged_();

  return { attemptId: id, email: email, questions: publicQuestions_(key.quiz1) };
}

function currentEmail_() {
  const email = Session.getActiveUser().getEmail();
  if (!email) {
    throw new Error('We could not read your email address. Sign in with your work Google account and open the link again.');
  }
  return email;
}

/** Column A is the question, B the correct answer, C onward the wrong answers. Row 1 is headers. */
function readQuestions_(name) {
  return getSheet_(name).getDataRange().getDisplayValues().slice(1)
    .map(function (row) {
      const cells = row.map(function (cell) { return cell.trim(); });
      return { question: cells[0], correct: cells[1], wrong: cells.slice(2).filter(Boolean) };
    })
    .filter(function (q) { return q.question && q.correct && q.wrong.length > 0; });
}

function deal_(q) {
  const options = shuffle_([q.correct].concat(q.wrong));
  return { question: q.question, options: options, correct: options.indexOf(q.correct) };
}

/** Strips the correct answers before anything is sent to the browser. */
function publicQuestions_(quiz) {
  return quiz.map(function (q) { return { question: q.question, options: q.options }; });
}

function grade_(quiz, answers) {
  const valid = Array.isArray(answers) && answers.length === quiz.length &&
    quiz.every(function (q, i) {
      return Number.isInteger(answers[i]) && answers[i] >= 0 && answers[i] < q.options.length;
    });
  if (!valid) {
    throw new Error('Please answer every question.');
  }
  let score = 0;
  const summary = quiz.map(function (q, i) {
    const right = answers[i] === q.correct;
    if (right) score++;
    return (i + 1) + '. ' + q.question + ' -> ' + q.options[answers[i]] + (right ? ' (correct)' : ' (wrong)');
  }).join('\n');
  return { score: score, summary: summary };
}

function shuffle_(items) {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

function findAttemptRow_(sheet, attemptId) {
  // Read the values directly: TextFinder can skip hidden or filtered cells.
  const ids = sheet.getRange(1, COL.id, Math.max(sheet.getLastRow(), 1), 1).getValues();
  const index = ids.findIndex(function (r) { return attemptId && r[0] === attemptId; });
  if (index < 0) {
    throw new Error('Attempt not found. Reload the page to start again.');
  }
  return index + 1;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

function getSheet_(name) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) {
    throw new Error('Missing tab "' + name + '". Run Quiz > Set up sheets.');
  }
  return sheet;
}

function writeTable_(sheet, column, rows) {
  const last = rows.length;
  if (last > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), last - sheet.getMaxRows());
  }
  const range = sheet.getRange(1, column, last, rows[0].length);
  if (column === 1) {
    // Keep scores as text, as in Results.
    sheet.getRange(1, 3, last, 2).setNumberFormat('@');
  }
  range.setValues(rows);
  sheet.getRange(1, column, 1, rows[0].length).setFontWeight('bold');
}

function createSheet_(name, rows) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
    sheet.getRange(1, 1, 1, rows[0].length).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.setColumnWidths(1, rows[0].length, 180);
  }
  return sheet;
}

function sampleRows_(label, count) {
  const rows = [];
  for (let i = 1; i <= count; i++) {
    rows.push([label + ' ' + i + ' (replace me)', 'Right answer', 'Wrong answer A', 'Wrong answer B', 'Wrong answer C']);
  }
  return rows;
}
