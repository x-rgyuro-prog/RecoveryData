// Minimal in-memory stand-ins for the Apps Script services that Code.gs uses.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

class Sheet {
  constructor() {
    this.rows = [];
    this.formats = {};
    this.formula = null;
    this.maxRows = 1000;
  }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(_, count) { this.maxRows += count; }
  hideColumns() {}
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
      setFormula(formula) { sheet.formula = formula; return range; },
      createTextFinder: (text) => ({
        matchEntireCell() { return this; },
        findNext() {
          const index = sheet.rows.findIndex((r) => r[0] === text);
          return index < 0 ? null : { getRow: () => index + 1 };
        },
      }),
    };
    return range;
  }
}

function load() {
  const sheets = new Map();
  const user = { email: 'driver@example.com' };
  const spreadsheet = {
    getSheetByName: (name) => sheets.get(name) ?? null,
    insertSheet(name) {
      const sheet = new Sheet();
      sheets.set(name, sheet);
      return sheet;
    },
  };
  const context = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet, flush() {} },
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
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8'), context);
  return { context, sheets, user };
}

module.exports = { load };
