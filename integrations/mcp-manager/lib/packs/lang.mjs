// SPDX-License-Identifier: MIT
// Small line-based readers for Python and TypeScript/JavaScript. They find definitions and their extent; they are not parsers.
export const languageOf = (file) =>
  /\.pyi?$/.test(file) ? 'py' : /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/.test(file) ? 'ts' : undefined;

const indentOf = (l) => /^[ \t]*/.exec(l)[0].replace(/\t/g, '    ').length;
const TS_DEF =
  /^(\s*)(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/;
const TS_CONST =
  /^(\s*)(?:export\s+)?(?:declare\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::.+?(?= = | =$|;|$))?(?:\s*=\s*(.*)|;?\s*)$/;
const TS_METHOD =
  /^(\s+)(?:(?:public|private|protected|static|override|readonly|async|get|set)\s+)*(#?[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^;]*$/;
const NOT_METHOD = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'function',
  'await',
  'super',
  'with',
  'else',
  'do',
  'typeof',
  'new',
  'throw',
]);

/** Marks lines that are inside a triple-quoted Python string, so text in them is never read as code. */
function pythonStrings(lines) {
  const inside = new Uint8Array(lines.length);
  let open = '';
  for (let i = 0; i < lines.length; i++) {
    inside[i] = open ? 1 : 0;
    let rest = lines[i];
    for (;;) {
      if (open) {
        const end = rest.indexOf(open);
        if (end < 0) break;
        rest = rest.slice(end + 3);
        open = '';
      } else {
        const m = /"""|'''|#|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/.exec(rest);
        if (!m || m[0] === '#') break;
        rest = rest.slice(m.index + m[0].length);
        if (m[0] === '"""' || m[0] === "'''") open = m[0];
      }
    }
  }
  return inside;
}

function pythonDefs(lines) {
  const inside = pythonStrings(lines);
  const defs = [];
  for (let i = 0; i < lines.length; i++) {
    if (inside[i]) continue;
    const m = /^(\s*)(?:async\s+)?(def|class)\s+(\w+)/.exec(lines[i]);
    const c = m ? undefined : /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/.exec(lines[i]);
    if (c) {
      // A bracketed constant ends where its closing bracket returns to the margin.
      let end = i;
      if (/[([{]\s*(#.*)?$/.test(lines[i]))
        while (end + 1 < lines.length && !/^[)\]}]/.test(lines[end])) end++;
      defs.push({ kind: 'const', name: c[1], start: i, end, indent: 0 });
      continue;
    }
    if (!m) continue;
    const indent = indentOf(lines[i]);
    let header = i;
    while (
      header < lines.length - 1 &&
      header - i < 60 &&
      !/:\s*(#.*)?$/.test(lines[header]) &&
      !/:\s*\S.*$/.test(lines[header].replace(/\([^()]*\)|\[[^\]]*\]/g, '').replace(/^[^)]*$/, ''))
    )
      header++;
    let end = header;
    for (let j = header + 1; j < lines.length; j++) {
      if (!lines[j].trim()) continue;
      if (!inside[j] && indentOf(lines[j]) <= indent) break;
      end = j;
    }
    let start = i;
    for (let j = i - 1; j >= 0 && i - j < 200; j--) {
      const l = lines[j];
      if (!l.trim() || inside[j] || indentOf(l) < indent) break;
      if (indentOf(l) > indent) continue;
      if (/^\s*@/.test(l)) start = j;
      // The closing bracket of a wrapped decorator keeps the search going; any other statement ends it.
      else if (!/^\s*[)\]}]/.test(l)) break;
    }
    defs.push({ kind: m[2], name: m[3], start, line: i, header, end, indent });
  }
  return defs;
}

/** Counts brackets outside strings, templates and comments until the definition closes. */
function closes(lines, from) {
  let depth = 0;
  let quote = '';
  let comment = false;
  for (let i = from; i < lines.length; i++) {
    const l = lines[i];
    for (let k = 0; k < l.length; k++) {
      const ch = l[k];
      if (comment) {
        if (ch === '*' && l[k + 1] === '/') ((comment = false), k++);
        continue;
      }
      if (quote) {
        if (ch === '\\') k++;
        else if (ch === quote) quote = '';
        continue;
      }
      if (ch === '/' && l[k + 1] === '/') break;
      if (ch === '/' && l[k + 1] === '*') comment = true;
      else if (ch === '/' && /([(,=:[!&|?{;]|=>|\breturn)\s*$/.test(l.slice(0, k))) {
        // A regular expression: its brackets and quotes are text.
        const from = k;
        let set = false;
        for (k++; k < l.length && (set || l[k] !== '/'); k++) {
          if (l[k] === '\\') k++;
          else if (l[k] === '[') set = true;
          else if (l[k] === ']') set = false;
        }
        if (k >= l.length) k = from;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        // An apostrophe in JSX text has no partner on its line.
        if (ch === '`' || l.indexOf(ch, k + 1) > 0) quote = ch;
      } else if (ch === '{' || ch === '(' || ch === '[') {
        depth++;
      } else if (ch === '}' || ch === ')' || ch === ']') depth--;
    }
    if (quote && quote !== '`') quote = '';
    if (depth > 0 || quote || comment) continue;
    let next = i + 1;
    while (next < lines.length && !lines[next].trim()) next++;
    const after = (lines[next] ?? '').trim();
    // An open operator at the end, or one that starts the next line, means the statement goes on.
    if (/(=>|[=&|?:,+({[]|\bextends)\s*(\/\/.*)?$/.test(l) || /^[|&](?!\})/.test(after)) continue;
    if (!/[;}]\s*$/.test(l) && /^([?:.={]|=>|extends\b|implements\b)/.test(after)) continue;
    return i;
  }
  return lines.length - 1;
}

function tsDefs(lines) {
  const defs = [];
  let owner;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const d = TS_DEF.exec(l);
    const c = d ? undefined : TS_CONST.exec(l);
    if (d || (c && (c[1] === '' || /=>|function\b|\($/.test(c[4] ?? '')))) {
      const indent = indentOf(l);
      // Locals inside functions are noise, except nested components and helpers that are functions themselves.
      if (indent > 4 && !d) continue;
      const end = closes(lines, i);
      const def = {
        kind: d ? d[2].replace('*', '') : 'const',
        name: d ? d[3] : c[3],
        start: i,
        line: i,
        end,
        indent,
      };
      defs.push(def);
      if (d?.[2] === 'class') owner = def;
      continue;
    }
    if (owner && i <= owner.end) {
      const m = TS_METHOD.exec(l);
      if (m && !NOT_METHOD.has(m[2]) && indentOf(l) === owner.indent + 2 && /[{(,]\s*$/.test(l))
        defs.push({
          kind: 'method',
          name: m[2],
          start: i,
          line: i,
          end: closes(lines, i),
          indent: indentOf(l),
        });
    }
  }
  return defs;
}

export function definitions(file, lines) {
  const language = languageOf(file);
  return language === 'py' ? pythonDefs(lines) : language === 'ts' ? tsDefs(lines) : [];
}
/** The innermost definition around a line. */
export function enclosing(defs, line) {
  let best;
  for (const d of defs)
    if (d.start <= line && line <= d.end && d.kind !== 'const' && (!best || d.start >= best.start)) best = d;
  return best;
}
export const signature = (lines, d, n = 150) => {
  let s = lines[d.line ?? d.start].trim();
  // Pull a wrapped parameter list onto one line.
  for (let i = (d.line ?? d.start) + 1; i <= Math.min(d.header ?? d.start, d.start + 12); i++)
    s += ' ' + lines[i].trim();
  s = s.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/,? \)/g, ')');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
