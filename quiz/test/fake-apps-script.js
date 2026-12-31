// Minimal in-memory stand-ins for the Apps Script services that Code.gs uses.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

class Sheet {
  constructor() {
    this.rows = [];
    this.formats = {};
    this.hidden = new Set();
    this.maxRows = 1000;
  }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(_, count) { this.maxRows += count; }
  hideColumns(column) { this.hidden.add(column); }
  clearContents() { this.rows = []; }
  setFrozenRows() {}
  setColumnWidths() {}
  getDataRange() {
    const width = Math.max(0, ...this.rows.map((r) => r.length));
    return this.getRange(1, 1, this.rows.length, width);
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    const sheet = this;
    if (typeof row === 'number' && row + numRows - 1 > this.maxRows) {
      throw new Error('Range is out of bounds');
    }
    const read = () => Array.from({ length: numRows }, (_, r) =>
      Array.from({ length: numCols }, (_, c) => sheet.rows[row - 1 + r]?.[col - 1 + c] ?? ''));
    const range = {
      getValues: read,
      getDisplayValues: () => read().map((r) => r.map(String)),
      setValues(values) {
        values.forEach((line, r) => line.forEach((value, c) => {
          sheet.rows[row - 1 + r] ??= [];
          sheet.rows[row - 1 + r][col - 1 + c] = value;
        }));
        return range;
      },
      setValue: (value) => range.setValues([[value]]),
      setNumberFormat(format) { sheet.formats[`${row},${col}`] = format; return range; },
      setFontWeight: () => range,
    };
    return range;
  }
}

function load() {
  const sheets = new Map();
  const user = { email: 'driver@example.com' };
  const properties = {};
  const alerts = [];
  // What the fake Slack holds, and every call the script made to it.
  const slack = { messages: [], users: {}, errors: {}, calls: [] };
  const fetch = (url, options) => {
    const method = url.split('/api/')[1];
    slack.calls.push({ method, params: { ...options.payload }, auth: options.headers.Authorization });
    let body = { ok: true };
    if (slack.errors[method]) {
      body = { ok: false, error: slack.errors[method] };
    } else if (method === 'conversations.history') {
      const oldest = Number(options.payload.oldest);
      body.messages = slack.messages.filter((m) => m.channel === options.payload.channel && Number(m.ts) >= oldest);
    } else if (method === 'users.lookupByEmail') {
      const id = slack.users[options.payload.email];
      body = id ? { ok: true, user: { id } } : { ok: false, error: 'users_not_found' };
    }
    return { getContentText: () => JSON.stringify(body) };
  };
  const spreadsheet = {
    getSheetByName: (name) => sheets.get(name) ?? null,
    insertSheet(name) {
      const sheet = new Sheet();
      sheets.set(name, sheet);
      return sheet;
    },
  };
  const context = vm.createContext({
    SpreadsheetApp: {
      getActiveSpreadsheet: () => spreadsheet,
      getUi: () => ({ alert: (text) => alerts.push(text) }),
      flush() {},
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (name) => properties[name] ?? null }) },
    UrlFetchApp: { fetch },
    Session: { getActiveUser: () => ({ getEmail: () => user.email }) },
    Utilities: { getUuid: () => crypto.randomUUID() },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    HtmlService: {
      createTemplateFromFile(name) {
        const source = fs.readFileSync(path.join(__dirname, '..', `${name}.html`), 'utf8');
        const template = {
          evaluate() {
            const html = source.replace('<?!= data ?>', () => template.data);
            const output = { html, setTitle: () => output, addMetaTag: () => output };
            return output;
          },
        };
        return template;
      },
    },
  });
  for (const file of ['Code.gs', 'Slack.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
  }
  return { context, sheets, user, properties, alerts, slack };
}

module.exports = { load };
