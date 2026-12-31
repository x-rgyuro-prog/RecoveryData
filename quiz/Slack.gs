// Replies in a location's daily Slack thread when someone finishes the quiz.
// Does nothing until SLACK_BOT_TOKEN is saved in Script properties.

const SLACK = {
  // How far back to look for the daily message.
  LOOKBACK_HOURS: 24,
  MESSAGE: ' completed the quiz.',
};

/** Menu action. Checks each location without posting anything. */
function testSlack() {
  const ui = SpreadsheetApp.getUi();
  const token = slackToken_();
  if (!token) {
    ui.alert('Add SLACK_BOT_TOKEN in Apps Script under Project Settings > Script properties.');
    return;
  }
  const lines = locations_().map(function (location) {
    try {
      return location.code + ': ' + (findDailyMessage_(token, location)
        ? 'found the daily message'
        : 'no workflow message with loc=' + location.code + ' in the last ' + SLACK.LOOKBACK_HOURS + ' hours');
    } catch (err) {
      return location.code + ': ' + err.message;
    }
  });
  if (lines.length === 0) {
    lines.push('Add your locations to the Slack Locations tab.');
  }
  try {
    slackApi_(token, 'users.lookupByEmail', { email: Session.getActiveUser().getEmail() });
    lines.push('Name lookup: working');
  } catch (err) {
    lines.push('Name lookup: ' + err.message);
  }
  ui.alert(lines.join('\n'));
}

/** Rows of the Slack Locations tab: location code, then channel ID. */
function locations_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.locations);
  if (!sheet) return [];
  return sheet.getDataRange().getDisplayValues().slice(1)
    .map(function (row) {
      return { code: String(row[0] || '').trim(), channel: String(row[1] || '').trim() };
    })
    .filter(function (l) { return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(l.code) && l.channel; });
}

function findLocation_(code) {
  const wanted = String(code || '').trim().toLowerCase();
  return locations_().find(function (l) { return l.code.toLowerCase() === wanted; }) || null;
}

/** The attempt is already saved, so a Slack problem is noted in Results and never shown to the user. */
function tryAnnounce_(attemptId) {
  try {
    announce_(attemptId);
  } catch (err) {
    console.error('Could not post to Slack: ' + err.message);
  }
}

function announce_(attemptId) {
  const token = slackToken_();
  if (!token) return;
  const sheet = getSheet_(SHEETS.results);
  const values = sheet.getRange(findAttemptRow_(sheet, attemptId), 1, 1, RESULT_HEADERS.length).getValues()[0];
  const location = findLocation_(values[COL.location - 1]);
  if (!location) return;

  const email = values[COL.email - 1];
  let note;
  try {
    const daily = findDailyMessage_(token, location);
    if (!daily) {
      note = 'No daily message found';
    } else {
      note = 'Posted ' + location.channel + ' ' + daily;
      if (alreadyPosted_(sheet, email, note)) {
        note = 'Already posted today';
      } else {
        slackApi_(token, 'chat.postMessage', {
          channel: location.channel,
          thread_ts: daily,
          text: slackName_(token, email) + SLACK.MESSAGE,
        });
      }
    }
  } catch (err) {
    note = 'Failed: ' + err.message;
  }
  withLock_(function () {
    sheet.getRange(findAttemptRow_(sheet, attemptId), COL.slack).setValue(note);
  });
}

/** Timestamp of the newest workflow message that contains this location's quiz link. */
function findDailyMessage_(token, location) {
  const link = new RegExp('[?&;]loc=' + location.code + '(?![A-Za-z0-9_-])', 'i');
  const params = {
    channel: location.channel,
    oldest: String(Math.floor(Date.now() / 1000) - SLACK.LOOKBACK_HOURS * 3600),
    limit: '100',
  };
  for (let page = 0; page < 5; page++) {
    const body = slackApi_(token, 'conversations.history', params);
    // bot_id means a workflow or app posted it, so a link pasted by a person doesn't count.
    const match = body.messages.find(function (m) { return m.bot_id && link.test(JSON.stringify(m)); });
    if (match) return match.ts;
    params.cursor = body.response_metadata && body.response_metadata.next_cursor;
    if (!params.cursor) break;
  }
  return null;
}

function alreadyPosted_(sheet, email, note) {
  return sheet.getRange(1, 1, sheet.getLastRow(), RESULT_HEADERS.length).getValues()
    .some(function (r) { return r[COL.email - 1] === email && r[COL.slack - 1] === note; });
}

/** An @mention if Slack knows the email, otherwise the email itself. */
function slackName_(token, email) {
  try {
    return '<@' + slackApi_(token, 'users.lookupByEmail', { email: email }).user.id + '>';
  } catch (err) {
    return email;
  }
}

function slackToken_() {
  return PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN');
}

function slackApi_(token, method, params) {
  const response = UrlFetchApp.fetch('https://slack.com/api/' + method, {
    method: 'post',
    headers: { Authorization: 'Bearer ' + token },
    payload: params,
    muteHttpExceptions: true,
  });
  const body = JSON.parse(response.getContentText());
  if (!body.ok) {
    throw new Error(body.error + (body.needed ? ' (add the ' + body.needed + ' permission)' : ''));
  }
  return body;
}
