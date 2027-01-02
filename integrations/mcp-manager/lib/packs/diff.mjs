// SPDX-License-Identifier: MIT
const GENERATED =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|requirements\.lock|uv\.lock|dist\/|build\/)|\.(min\.js|map|snap|svg|png|log|html)$/i;
const TEST = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.\w+$|(^|\/)test_[^/]+\.py$/i;
const DOCS = /\.(md|mdx|rst|txt)$|(^|\/)docs\//i;
const DATA = /\.(json|csv|xml|ya?ml|toml)$/i;

export function parseDiff(raw) {
  return raw
    .split(/^diff --git /m)
    .slice(1)
    .map((part) => {
      const lines = part.trimEnd().split('\n');
      const path = /^\+\+\+ b\/(.+)$/m.exec(part)?.[1] ?? / b\/(.+)$/.exec(lines[0])?.[1] ?? lines[0];
      const first = lines.findIndex((l) => l.startsWith('@@'));
      const body = first < 0 ? [] : lines.slice(first);
      const hunks = [];
      for (const l of body) {
        if (l.startsWith('@@')) hunks.push([l]);
        else hunks.at(-1).push(l);
      }
      const notes = [];
      if (/^new file mode/m.test(part)) notes.push('new');
      if (/^deleted file mode/m.test(part)) notes.push('deleted');
      const from = /^rename from (.+)$/m.exec(part)?.[1];
      if (from) notes.push(`renamed from ${from}`);
      if (/^Binary files/m.test(part)) notes.push('binary');
      const header = `--- ${path}${notes.length ? ` (${notes.join(', ')})` : ''}`;
      // A new file is all additions, so the leading "+" on every line carries nothing.
      const plain = notes.includes('new') || notes.includes('deleted');
      const texts = hunks.map((h) => (plain ? h.slice(1).map((l) => l.slice(1)) : h).join('\n'));
      const kind =
        GENERATED.test(path) || notes.includes('binary')
          ? 'generated'
          : TEST.test(path)
            ? 'test'
            : DOCS.test(path)
              ? 'docs'
              : DATA.test(path) && !/^\.github\//.test(path)
                ? 'data'
                : 'source';
      return {
        path,
        kind,
        header,
        hunks: texts,
        defs: hunks.map(definitions),
        text: [header, ...texts].join('\n'),
        raw: body,
        added: body.filter((l) => l.startsWith('+')).length,
        removed: body.filter((l) => l.startsWith('-')).length,
        note: notes.join(', '),
      };
    });
}
const DEFINITION =
  /^\+\s*(?:(?:export|default|public|private|protected|static|abstract|async|pub)\s+)*(?:(?:def|class|function\*?|func|fn|interface|struct|enum|trait|type)\s+([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|\w+\s*=>))/;
/** What one hunk adds, as "name:line" in the new file. Enough to go and read the right lines of a diff that is too long to show. */
function definitions(hunk) {
  let line = Number(/^@@ -\S+ \+(\d+)/.exec(hunk[0])?.[1] ?? 1) - 1;
  return hunk.slice(1).flatMap((l) => {
    if (l.startsWith('-') || l.startsWith('\\')) return [];
    line++;
    const m = DEFINITION.exec(l);
    return m ? [`${m[1] ?? m[2]}:${line}`] : [];
  });
}

const ORDER = { source: 0, test: 1, data: 2, docs: 3, generated: 4 };
/** Source first and small changes before large ones, so one page covers as many files as it can. */
export const rank = (files) =>
  [...files].sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.text.length - b.text.length);

export function testNames(file) {
  const names = file.raw.flatMap((l) => {
    const m = /^\+\s*(?:async\s+)?def (test_\w+)|^\+\s*(?:it|test)(?:\.\w+)*\(\s*['"`](.+?)['"`]/.exec(l);
    return m ? [m[1] ?? m[2]] : [];
  });
  return [...new Set(names)];
}

export function sections(markdown) {
  const out = [{ title: '', text: '' }];
  for (const line of (markdown ?? '').split(/\r?\n/)) {
    const h = /^#{1,4}\s+(.+)/.exec(line);
    if (h) out.push({ title: h[1].trim(), text: '' });
    else out.at(-1).text += line + '\n';
  }
  return out;
}
