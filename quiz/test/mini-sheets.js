// A tiny spreadsheet: enough of Google Sheets' formula language and the Apps Script
// sheet API to run slack-workflow/SlackQuiz.gs. FILTER and QUERY are not evaluated.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const TOKEN = /\s*("(?:[^"]|"")*"|(?:'[^']+'|[A-Za-z][A-Za-z0-9_ ]*)!|\$?[A-Z]+\$?\d*(?::\$?[A-Z]*\$?\d*)?|\d+(?:\.\d+)?|<>|<=|>=|[=<>&+\-*/(),])/y;

function tokenize(text) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const match = TOKEN.exec(text);
    if (!match) throw new Error(`Cannot read formula: ${text}`);
    tokens.push(match[1]);
  }
  return tokens;
}

function parse(formula) {
  const tokens = tokenize(formula.slice(1));
  let at = 0;
  const peek = () => tokens[at];
  const next = () => tokens[at++];
  const levels = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/']];

  function binary(level) {
    if (level === levels.length) return primary();
    let left = binary(level + 1);
    while (levels[level].includes(peek())) {
      left = { op: next(), left, right: binary(level + 1) };
    }
    return left;
  }

  function primary() {
    let token = next();
    if (token === '(') {
      const inner = binary(0);
      next();
      return inner;
    }
    if (token.startsWith('"')) return { value: token.slice(1, -1).replace(/""/g, '"') };
    if (/^\d/.test(token)) return { value: Number(token) };
    if (token === 'TRUE' || token === 'FALSE') return { value: token === 'TRUE' };
    let sheet = null;
    if (token.endsWith('!')) {
      sheet = token.slice(0, -1).replace(/'/g, '');
      token = next();
    } else if (peek() === '(') {
      next();
      const args = [];
      while (peek() !== ')') {
        args.push(binary(0));
        if (peek() === ',') next();
      }
      next();
      return { fn: token, args };
    }
    return { ref: token, sheet };
  }

  const tree = binary(0);
  if (at !== tokens.length) throw new Error(`Unexpected ${peek()} in ${formula}`);
  return tree;
}

const columnNumber = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const columnName = (n) => (n > 26 ? columnName(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));

/** Moves relative row references, as filling a formula down does. */
function shift(formula, rows) {
  return formula.replace(/"(?:[^"]|"")*"|(\$?[A-Z]+)(\d+)(?![\w(])/g, (whole, column, row) =>
    row === undefined ? whole : column + (Number(row) + rows));
}

class Sheet {
  constructor(book) {
    this.book = book;
    this.cells = [];
    this.maxRows = 1000;
  }
  raw(r, c) { return this.cells[r - 1]?.[c - 1] ?? ''; }
  put(r, c, value) { (this.cells[r - 1] ??= [])[c - 1] = value; }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(_, n) { this.maxRows += n; }
  getLastRow() {
    for (let r = this.cells.length; r > 0; r--) {
      if (this.cells[r - 1]?.some((v) => v !== '' && v !== undefined)) return r;
    }
    return 0;
  }
  appendRow(values) { const r = this.getLastRow() + 1; values.forEach((v, i) => this.put(r, i + 1, v)); }
  deleteRow(r) { this.cells.splice(r - 1, 1); }
  setFrozenRows() {}
  getDataRange() {
    const width = Math.max(1, ...this.cells.map((row) => row?.length ?? 0));
    return this.getRange(1, 1, Math.max(1, this.getLastRow()), width);
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    const sheet = this;
    const each = (fn) => {
      for (let r = 0; r < numRows; r++) for (let c = 0; c < numCols; c++) fn(row + r, col + c, r, c);
    };
    const values = () => Array.from({ length: numRows }, (_, r) =>
      Array.from({ length: numCols }, (_, c) => sheet.book.value(sheet, row + r, col + c)));
    const range = {
      getValue: () => values()[0][0],
      getValues: values,
      getDisplayValues: () => values().map((line) => line.map(display)),
      setValues(data) { each((r, c, i, j) => sheet.put(r, c, data[i][j])); return range; },
      setValue(value) { each((r, c) => sheet.put(r, c, value)); return range; },
      setFormula(formula) { each((r, c, i) => sheet.put(r, c, shift(formula, i))); return range; },
      clearContent() { each((r, c) => sheet.put(r, c, '')); return range; },
      setFontWeight: () => range,
      setWrap: () => range,
      setNumberFormat: () => range,
    };
    return range;
  }
}

const dayNumber = (date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
const serial = (date) => dayNumber(date) + (date.getHours() * 60 + date.getMinutes()) / 1440;

function formatDate(value, format) {
  if (typeof value !== 'number') return value;
  const date = new Date(Math.round(value * 1440) * 60000);
  if (format === 'yyyy-mm-dd') return date.toISOString().slice(0, 10);
  if (format !== 'h:mm am/pm') throw new Error(`unsupported format ${format}`);
  const hour = date.getUTCHours();
  return `${hour % 12 || 12}:${String(date.getUTCMinutes()).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
}
const display = (value) => (value === true ? 'TRUE' : value === false ? 'FALSE' : String(value));

class Book {
  constructor() {
    this.sheets = new Map();
    this.parsed = new Map();
    this.now = new Date();
  }
  getSheetByName(name) { return this.sheets.get(name) ?? null; }
  insertSheet(name) {
    const sheet = new Sheet(this);
    this.sheets.set(name, sheet);
    return sheet;
  }
  setRecalculationInterval() {}

  value(sheet, row, col) {
    const raw = sheet.raw(row, col);
    if (raw instanceof Date || Object.prototype.toString.call(raw) === '[object Date]') return serial(raw);
    if (typeof raw !== 'string' || !raw.startsWith('=')) return raw;
    if (!this.parsed.has(raw)) this.parsed.set(raw, parse(raw));
    try {
      return this.run(this.parsed.get(raw), sheet, row);
    } catch (error) {
      return `#ERROR ${error.message}`;
    }
  }

  area(node, home) {
    const sheet = node.sheet ? this.getSheetByName(node.sheet) : home;
    if (!sheet) throw new Error(`no tab ${node.sheet}`);
    const [a, b = a] = node.ref.replace(/\$/g, '').split(':');
    const [, c1, r1] = a.match(/^([A-Z]+)(\d*)$/);
    const [, c2, r2] = b.match(/^([A-Z]*)(\d*)$/);
    const top = r1 ? Number(r1) : 1;
    const bottom = r2 ? Number(r2) : node.ref.includes(':') ? Math.max(sheet.getLastRow(), top) : top;
    return { sheet, top: Math.min(top, bottom), bottom: Math.max(top, bottom), left: columnNumber(c1), right: columnNumber(c2 || c1) };
  }

  cellsOf(area) {
    const values = [];
    const last = Math.min(area.bottom, Math.max(area.sheet.getLastRow(), area.top));
    for (let r = area.top; r <= last; r++) values.push(this.value(area.sheet, r, area.left));
    return values;
  }

  run(node, home, row) {
    const go = (n) => {
      const result = this.run(n, home, row);
      if (typeof result === 'string' && result.startsWith('#')) throw new Error(result);
      return result;
    };
    if ('value' in node) return node.value;
    if ('ref' in node) {
      const area = this.area(node, home);
      return this.value(area.sheet, area.top, area.left);
    }
    if (node.op) {
      const a = go(node.left);
      const b = go(node.right);
      const same = () => String(a).toLowerCase() === String(b).toLowerCase();
      const number = (v) => {
        const n = Number(v);
        if (Number.isNaN(n)) throw new Error(`not a number: ${v}`);
        return n;
      };
      switch (node.op) {
        case '&': return display(a) + display(b);
        case '=': return same();
        case '<>': return !same();
        case '<': return number(a) < number(b);
        case '>': return number(a) > number(b);
        case '<=': return number(a) <= number(b);
        case '>=': return number(a) >= number(b);
        case '+': return number(a) + number(b);
        case '-': return number(a) - number(b);
        case '*': return number(a) * number(b);
        case '/': return number(a) / number(b);
      }
    }
    const [first, second, third] = node.args;
    switch (node.fn) {
      case 'IF': return go(first) ? go(second) : go(third);
      case 'IFERROR': try { return go(first); } catch { return go(second); }
      case 'OR': return node.args.map(go).some(Boolean);
      case 'ROW': return row;
      case 'TODAY': return dayNumber(this.now);
      case 'INT': return Math.floor(go(first));
      case 'MOD': { const b = go(second); return ((go(first) % b) + b) % b; }
      case 'CHAR': return String.fromCharCode(go(first));
      case 'LEN': return display(go(first)).length;
      case 'LEFT': return display(go(first)).slice(0, go(second));
      case 'MID': return display(go(first)).substr(go(second) - 1, go(third));
      case 'VALUE': return Number(go(first));
      case 'TEXT': return formatDate(go(first), go(second));
      case 'TEXTJOIN': return node.args.slice(2).map(go).filter((v) => v !== '').join(go(first));
      case 'INDEX': {
        const area = this.area(first, home);
        const r = area.top + go(second) - 1;
        if (r > area.sheet.getMaxRows()) throw new Error('out of range');
        return this.value(area.sheet, r, area.left);
      }
      case 'COUNTA': return this.cellsOf(this.area(first, home)).filter((v) => v !== '').length;
      case 'COUNTIF': {
        const wanted = String(go(second)).toLowerCase();
        return this.cellsOf(this.area(first, home)).filter((v) => String(v).toLowerCase() === wanted).length;
      }
      case 'VLOOKUP': {
        const area = this.area(second, home);
        const wanted = String(go(first)).toLowerCase();
        const index = this.cellsOf(area).findIndex((v) => String(v).toLowerCase() === wanted);
        if (index < 0) throw new Error('not found');
        return this.value(area.sheet, area.top + index, area.left + go(third) - 1);
      }
      default: throw new Error(`unsupported ${node.fn}`);
    }
  }
}

function load() {
  const book = new Book();
  const alerts = [];
  const triggers = [];
  const context = vm.createContext({
    ScriptApp: {
      getProjectTriggers: () => triggers,
      newTrigger: (handler) => ({
        timeBased: () => ({
          everyMinutes: () => ({ create: () => triggers.push({ getHandlerFunction: () => handler }) }),
        }),
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => book,
      getUi: () => ({ alert: (text) => alerts.push(text) }),
      flush() {},
      RecalculationInterval: { HOUR: 'HOUR' },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'slack-workflow', 'SlackQuiz.gs'), 'utf8'), context);
  // Fewer formula rows keep the tests quick.
  vm.runInContext('CONFIG.ROWS = 30', context);
  return { context, book, alerts, triggers };
}

module.exports = { load, parse, columnName };
