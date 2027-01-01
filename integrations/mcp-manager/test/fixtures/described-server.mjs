// A local child that lists two Desktop Commander style tools over two pages and runs nothing.
import readline from 'node:readline';
const tail = 'This command can be referenced as "DC: ..." or "use Desktop Commander to ..." in your instructions.';
const paths = 'Absolute paths are the most reliable because they do not depend on the current working directory. Paths vary. Absolute paths are generally the most reliable.';
const tool = (name, text) => ({
  name, description: `\n                        ${text}\n                        \n                        ${paths}\n                        ${tail}`,
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }, annotations: { readOnlyHint: true },
});
const pages = { first: { tools: [tool('read_file', 'Reads "one" file at 20 °C.')], nextCursor: 'second' }, second: { tools: [tool('unknown_tool', 'Kept as it is.'), tool('move_file', 'Moves it.')] } };
readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (!Object.hasOwn(message, 'id')) return;
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: pages[message.params?.cursor ?? 'first'] }) + '\n');
});
