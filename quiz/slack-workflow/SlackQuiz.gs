// Sheet behind the Slack Workflow Builder version of the quiz. Slack writes answers
// to plain tabs and reads results from formula tabs, so grading happens as soon as
// a row arrives. Apps Script triggers don't run for rows added by Slack.

const CONFIG = {
  // Days before the questions start over, at three a day.
  DAYS: 30,
  // How many submissions the formula tabs can grade.
  ROWS: 5000,
  // Quiz 1 scores at or below this get the second quiz.
  QUIZ1_MAX_FAILING_SCORE: 1,
  // Quiz 2 fails at or below this fraction correct (0.6 = 3/5 or 6/10).
  QUIZ2_FAIL_AT_OR_BELOW: 0.6,
  STANDARD_MAX: 10,
};

// Tabs Slack adds rows to. A timer records the time, and rewrites Date to match,
// because the dates Slack writes don't arrive in one consistent form.
const SLACK_TABS = ['Started', 'Answers', 'Quiz 2 Answers'];
const TIME_FORMAT = 'yyyy-mm-dd h:mm am/pm';

const LETTERS = ['A', 'B', 'C', 'D'];
const BANK_HEADERS = ['Question', 'Correct Answer', 'Wrong Answer 1', 'Wrong Answer 2', 'Wrong Answer 3', 'Where To Study'];
const DEFAULT_STUDY = 'the training deck for this topic';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Quiz')
    .addItem('1. Set up tabs', 'setup')
    .addItem('2. Build quizzes', 'buildQuizzes')
    .addItem('3. Test the sheet', 'testSheet')
    .addToUi();
}

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  table_('Question Bank', BANK_HEADERS);
  table_('Standard Quiz', BANK_HEADERS);
  const settings = table_('Settings', ['Setting', 'Value']);
  if (!settings.getRange(2, 2).getValue()) {
    settings.getRange(2, 1, 1, 2).setValues([['Where to study, when a question has none', DEFAULT_STUDY]]);
  }

  // Written by Slack. Keep formulas off these tabs.
  table_('Started', ['Date', 'Email', 'Location', 'Time']);
  table_('Answers', ['Date', 'Set', 'Email', 'Answer 1', 'Answer 2', 'Answer 3', 'Answer Key', 'Time']);
  const quiz2Headers = ['Date', 'Email', 'Answer Key'];
  for (let i = 1; i <= CONFIG.STANDARD_MAX; i++) quiz2Headers.push('Answer ' + i);
  table_('Quiz 2 Answers', quiz2Headers.concat('Time'));
  // Rows already there arrived at an unknown time.
  fillTimes_('not recorded');
  startClock_();

  table_('Days', ['Set', 'Question 1', 'Question 2', 'Question 3', 'Answer Key', 'Note 1', 'Note 2', 'Note 3']);
  table_('Standard Form', ['Number', 'Question', 'Correct', 'Note']);
  setUpToday_();
  setUpMarks_();
  setUpMarks2_();
  setUpLog_();
  setUpFlagged_();
  // TODAY() must move on even when nobody has the sheet open.
  ss.setRecalculationInterval(SpreadsheetApp.RecalculationInterval.HOUR);
}

/** Runs every minute, so each time is within about a minute of the row arriving. */
function stampTimes() {
  fillTimes_(new Date());
}

function fillTimes_(value) {
  SLACK_TABS.forEach(function (tab) {
    const sheet = sheet_(tab);
    const rows = sheet.getDataRange().getValues();
    const time = rows[0].indexOf('Time');
    const email = rows[0].indexOf('Email');
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][email] !== '' && !rows[i][time]) {
        sheet.getRange(i + 1, time + 1).setValue(value).setNumberFormat(TIME_FORMAT);
        if (typeof value !== 'string') {
          sheet.getRange(i + 1, 1).setValue(value).setNumberFormat('yyyy-mm-dd');
        }
      }
    }
  });
}

function startClock_() {
  const running = ScriptApp.getProjectTriggers().some(function (trigger) {
    return trigger.getHandlerFunction() === 'stampTimes';
  });
  if (!running) {
    ScriptApp.newTrigger('stampTimes').timeBased().everyMinutes(1).create();
  }
}

/**
 * Gives each day three bank questions in sheet order, so rebuilding doesn't move
 * them to other days, and lays out the standard quiz.
 */
function buildQuizzes() {
  const ui = SpreadsheetApp.getUi();
  const bank = readQuestions_('Question Bank');
  const standard = readQuestions_('Standard Quiz').slice(0, CONFIG.STANDARD_MAX);
  if (bank.length < 3 || standard.length === 0) {
    ui.alert('Add at least 3 questions to Question Bank and 1 to Standard Quiz first.');
    return;
  }

  const days = [];
  for (let set = 1; set <= CONFIG.DAYS && set * 3 <= bank.length; set++) {
    const three = bank.slice((set - 1) * 3, set * 3).map(function (q) {
      return layOut_(q, Math.floor(Math.random() * (q.wrong.length + 1)));
    });
    days.push([set]
      .concat(three.map(function (q, i) { return (i + 1) + '. ' + q.text; }))
      .concat([three.map(function (q) { return q.letter; }).join('')])
      .concat(three.map(function (q) { return q.note; })));
  }

  // The correct letter depends only on row order, so rebuilding doesn't
  // change the form already typed into Slack.
  const form = standard.map(function (q, i) {
    const laid = layOut_(q, i % (q.wrong.length + 1));
    return [i + 1, laid.text, laid.letter, laid.note];
  });

  replaceRows_('Days', days);
  replaceRows_('Standard Form', form);
  const sheet = sheet_('Standard Form');
  sheet.getRange(1, 8, 2, 1).setValues([['Answer Key'], [form.map(function (r) { return r[2]; }).join('')]]);
  let message = 'Built ' + days.length + ' days of questions and a ' + form.length + '-question second quiz.';
  const wanted = CONFIG.DAYS * 3;
  if (bank.length < wanted) {
    message += ' Add ' + (wanted - bank.length) + ' more questions to reach ' + CONFIG.DAYS + ' days.';
  } else if (bank.length > wanted) {
    message += ' Only the first ' + wanted + ' questions in the bank are used.';
  }
  ui.alert(message);
}

/** Adds made-up submissions, checks the results the workflow would read, then removes them. */
function testSheet() {
  const ui = SpreadsheetApp.getUi();
  SpreadsheetApp.flush();
  const today = sheet_('Today').getRange(2, 1, 1, 8).getDisplayValues()[0];
  const date = today[1], set = today[2], key = today[6], standardKey = today[7];
  if (!/^[A-D]{3}$/.test(key) || !/^[A-D]+$/.test(standardKey)) {
    ui.alert('Run "2. Build quizzes" first.');
    return;
  }

  const pass = 'selftest-pass@example.test';
  const fail = 'selftest-fail@example.test';
  const quit = 'selftest-quit@example.test';
  const wrong = function (letters) {
    return letters.split('').map(function (l) { return l === 'A' ? 'B' : 'A'; });
  };
  const problems = [];
  const expect = function (tab, column, value, wanted) {
    const found = findRow_(tab, column, value);
    Object.keys(wanted).forEach(function (name) {
      const actual = found ? found[name] : '(no row)';
      if (actual !== wanted[name]) {
        problems.push(tab + ' > ' + name + ' for ' + value + ': expected ' + wanted[name] + ', got ' + actual);
      }
    });
  };

  try {
    [pass, fail, quit].forEach(function (email) { sheet_('Started').appendRow([date, email, 'TEST']); });
    sheet_('Answers').appendRow([date, set, pass].concat(key.split(''), [key]));
    sheet_('Answers').appendRow([date, set, fail].concat(wrong(key), [key]));
    sheet_('Quiz 2 Answers').appendRow([date, fail, standardKey].concat(wrong(standardKey)));
    SpreadsheetApp.flush();

    const total = standardKey.length;
    expect('Marks', 'Email', pass, { Score: '3/3', Result: 'PASS' });
    expect('Marks', 'Email', fail, { Score: '0/3', Result: 'QUIZ2' });
    expect('Marks 2', 'Email', fail, { Score: '0/' + total, Result: 'FAIL' });
    expect('Log', 'Email', pass, { 'Quiz 1': '3/3', 'Quiz 2': 'N/A', Flagged: 'NO' });
    expect('Log', 'Email', fail, { 'Quiz 1': '0/3', 'Quiz 2': '0/' + total, Flagged: 'YES' });
    expect('Log', 'Email', quit, { 'Quiz 1': '0/3', Flagged: 'YES' });
    const feedback = findRow_('Marks', 'Email', fail);
    if (!feedback || feedback.Feedback.indexOf('Missed:') < 0) {
      problems.push('Marks > Feedback does not list the missed questions.');
    }
  } finally {
    ['Started', 'Answers', 'Quiz 2 Answers'].forEach(removeTestRows_);
  }
  ui.alert(problems.length ? 'Problems found:\n' + problems.join('\n') : 'All checks passed.');
}

function setUpToday_() {
  const sheet = table_('Today', ['Key', 'Date', 'Set', 'Question 1', 'Question 2', 'Question 3', 'Answer Key', 'Standard Key']);
  const day = function (column) { return '=INDEX(Days!$' + column + ':$' + column + ',$C$2+1)'; };
  if (!sheet.getRange(2, 10).getValue()) {
    sheet.getRange(1, 10, 2, 1).setValues([['Start Date'], [new Date()]]);
  }
  sheet.getRange(2, 1).setValue('TODAY');
  [
    '=TEXT(TODAY(),"yyyy-mm-dd")',
    '=MOD(TODAY()-INT($J$2),COUNTA(Days!$A$2:$A))+1',
    day('B'), day('C'), day('D'), day('E'),
    "='Standard Form'!$H$2",
  ].forEach(function (formula, i) { sheet.getRange(2, i + 2).setFormula(formula); });
  // Sheets formats a number worked out from TODAY() as a date.
  sheet.getRange(2, 3).setNumberFormat('0');
}

/** One row per row of Answers. "Email" is filled only on each person's newest row. */
function setUpMarks_() {
  const cell = function (column) { return 'INDEX(Answers!$' + column + ':$' + column + ',ROW())'; };
  const letter = function (i) { return 'MID(' + cell('G') + ',' + i + ',1)'; };
  const answers = ['D', 'E', 'F'];
  const correct = answers.map(function (c, i) { return '(' + cell(c) + '=' + letter(i + 1) + ')'; }).join('+');
  const notes = answers.map(function (c, i) {
    const note = ['F', 'G', 'H'][i];
    return 'IF(' + cell(c) + '=' + letter(i + 1) + ',"",INDEX(Days!$' + note + ':$' + note + ',' + cell('B') + '+1))';
  }).join(',');
  formulaTable_('Marks', {
    'Email': '=IF($F2="","",IF(COUNTIF($F3:$F$' + (CONFIG.ROWS + 2) + ',$F2)=0,$F2,""))',
    'Score': '=IF($F2="","",$G2&"/3")',
    'Result': '=IF($F2="","",IF($G2<=' + CONFIG.QUIZ1_MAX_FAILING_SCORE + ',"QUIZ2","PASS"))',
    'Feedback': '=IF($F2="","",IF($G2=3,"You got all three right.",TEXTJOIN(CHAR(10)&CHAR(10),TRUE,' + notes + ')))',
    'Date': '=IF($F2="","",TEXT(' + cell('A') + ',"yyyy-mm-dd"))',
    'Person': '=IFERROR(' + cell('C') + '&"","")',
    'Correct': '=IF($F2="","",' + correct + ')',
    'Day Key': '=IF($F2="","",$E2&"|"&$F2)',
    'Day Score': '=$B2',
  });
}

function setUpMarks2_() {
  const cell = function (column) { return "INDEX('Quiz 2 Answers'!$" + column + ':$' + column + ',ROW())'; };
  const correct = [];
  const notes = [];
  for (let i = 1; i <= CONFIG.STANDARD_MAX; i++) {
    const letter = 'MID(' + cell('C') + ',' + i + ',1)';
    const answer = cell(String.fromCharCode('C'.charCodeAt(0) + i));
    correct.push('(' + answer + '=' + letter + ')*(' + letter + '<>"")');
    notes.push('IF(OR(' + letter + '="",' + answer + '=' + letter + '),"",\'Standard Form\'!$D$' + (i + 1) + ')');
  }
  formulaTable_('Marks 2', {
    'Email': '=IF($F2="","",IF(COUNTIF($F3:$F$' + (CONFIG.ROWS + 2) + ',$F2)=0,$F2,""))',
    'Score': '=IF($F2="","",$G2&"/"&LEN(' + cell('C') + '))',
    'Result': '=IF($F2="","",IF($G2/LEN(' + cell('C') + ')<=' + CONFIG.QUIZ2_FAIL_AT_OR_BELOW + ',"FAIL","PASS"))',
    'Feedback': '=IF($F2="","",IF($G2=LEN(' + cell('C') + '),"You got all of them right.",TEXTJOIN(CHAR(10)&CHAR(10),TRUE,' + notes.join(',') + ')))',
    'Date': '=IF($F2="","",TEXT(' + cell('A') + ',"yyyy-mm-dd"))',
    'Person': '=IFERROR(' + cell('B') + '&"","")',
    'Correct': '=IF($F2="","",' + correct.join('+') + ')',
    'Day Key': '=IF($F2="","",$E2&"|"&$F2)',
    'Day Score': '=$B2',
    'Day Result': '=$C2',
  });
}

/**
 * One row per person per day, scoring the first answers sent. A retake can't clear a
 * flag, and neither can answering after leaving an earlier try unanswered.
 */
function setUpLog_() {
  const cell = function (column) { return 'INDEX(Started!$' + column + ':$' + column + ',ROW())'; };
  const passed = 'VALUE(LEFT($D2,1))>' + CONFIG.QUIZ1_MAX_FAILING_SCORE;
  const all = function (column) { return column + '$2:' + column + '$' + (CONFIG.ROWS + 1); };
  const unanswered = 'COUNTIF(' + all('$G') + ',$G2)>COUNTIF(Marks!' + all('$H') + ',$G2)';
  formulaTable_('Log', {
    'Date': '=IF($B2="","",TEXT(' + cell('A') + ',"yyyy-mm-dd")&IF(' + cell('D') + '="",""," "&TEXT(' + cell('D') + ',"h:mm am/pm")))',
    'Email': '=IF($G2="","",IF(COUNTIF($G$1:$G1,$G2)>0,"",' + cell('B') + '))',
    'Location': '=IF($B2="","",' + cell('C') + ')',
    'Quiz 1': '=IF($B2="","",IFERROR(VLOOKUP($G2,Marks!$H:$I,2,FALSE),"0/3"))',
    'Quiz 2': '=IF($B2="","",IF(' + passed + ',"N/A",IFERROR(VLOOKUP($G2,\'Marks 2\'!$H:$I,2,FALSE),"0/"&LEN(\'Standard Form\'!$H$2))))',
    'Flagged': '=IF($B2="","",IF(' + unanswered + ',"YES",IF(' + passed + ',"NO",IF(IFERROR(VLOOKUP($G2,\'Marks 2\'!$H:$J,3,FALSE),"FAIL")="PASS","NO","YES"))))',
    'Day Key': '=IFERROR(IF(' + cell('B') + '="","",TEXT(' + cell('A') + ',"yyyy-mm-dd")&"|"&' + cell('B') + '),"")',
  });
}

function setUpFlagged_() {
  const sheet = table_('Flagged', ['Date', 'Email', 'Location', 'Quiz 1', 'Quiz 2', 'Flagged', '', 'Email', 'Times Flagged']);
  const last = CONFIG.ROWS + 1;
  sheet.getRange(2, 1).setFormula('=IFERROR(FILTER(Log!A2:F' + last + ',Log!F2:F' + last + '="YES"),"")');
  sheet.getRange(2, 8).setFormula('=IFERROR(QUERY(Log!B2:F' + last +
    ',"select B, count(B) where F = \'YES\' group by B order by count(B) desc label count(B) \'\'",0),"")');
}

function table_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  return sheet;
}

function formulaTable_(name, columns) {
  const headers = Object.keys(columns);
  const sheet = table_(name, headers);
  // One spare row, so the "rows below me" ranges stay inside the sheet.
  if (sheet.getMaxRows() < CONFIG.ROWS + 2) {
    sheet.insertRowsAfter(sheet.getMaxRows(), CONFIG.ROWS + 2 - sheet.getMaxRows());
  }
  headers.forEach(function (header, i) {
    sheet.getRange(2, i + 1, CONFIG.ROWS, 1).setFormula(columns[header]);
  });
}

function replaceRows_(name, rows) {
  const sheet = sheet_(name);
  if (sheet.getLastRow() > 1) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, rows[0].length).clearContent();
  }
  if (rows.length + 1 > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), rows.length + 1 - sheet.getMaxRows());
  }
  sheet.getRange(2, 1, rows.length, rows[0].length).setValues(rows).setWrap(true);
}

function readQuestions_(name) {
  const fallback = sheet_('Settings').getRange(2, 2).getValue() || DEFAULT_STUDY;
  return sheet_(name).getDataRange().getDisplayValues().slice(1)
    .map(function (row) {
      const cells = row.map(function (c) { return String(c).trim(); });
      return {
        question: cells[0],
        correct: cells[1],
        wrong: cells.slice(2, 5).filter(Boolean),
        study: cells[5] || fallback,
      };
    })
    .filter(function (q) { return q.question && q.correct && q.wrong.length > 0; });
}

/** Question text with lettered choices, putting the correct answer at the given position. */
function layOut_(q, position) {
  const options = shuffle_(q.wrong);
  options.splice(position, 0, q.correct);
  return {
    text: [q.question].concat(options.map(function (o, i) { return LETTERS[i] + ') ' + o; })).join('\n'),
    letter: LETTERS[position],
    note: 'Missed: ' + q.question + '\nReview: ' + q.study,
  };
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

function sheet_(name) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) {
    throw new Error('Missing tab "' + name + '". Run Quiz > 1. Set up tabs.');
  }
  return sheet;
}

function findRow_(tab, column, value) {
  const rows = sheet_(tab).getDataRange().getDisplayValues();
  const headers = rows[0];
  const at = headers.indexOf(column);
  const row = rows.slice(1).find(function (r) { return r[at] === value; });
  if (!row) return null;
  return headers.reduce(function (found, header, i) {
    found[header] = row[i];
    return found;
  }, {});
}

function removeTestRows_(tab) {
  const sheet = sheet_(tab);
  const rows = sheet.getDataRange().getDisplayValues();
  const emailColumn = rows[0].indexOf('Email');
  for (let i = rows.length - 1; i > 0; i--) {
    if (/@example\.test$/.test(rows[i][emailColumn])) sheet.deleteRow(i + 1);
  }
}
