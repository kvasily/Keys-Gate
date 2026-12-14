// Connects to each host listed in a text file (one saved session name or user@host per line),
// runs a command on each and writes the first line of its output to a CSV file.
const list = await skrt.prompt('File with one host per line:');
if (!list) return;
const out = list.replace(/\.[^.\\/]*$/, '') + '-versions.csv';
await skrt.writeFile(out, 'host,version\n');
for (const host of (await skrt.readFile(list)).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
  try {
    const tab = await skrt.connect(host, { timeoutMs: 20000 });
    await tab.waitFor(/[$#>] ?$/, 20000);
    await tab.sendLine('uname -sr');
    const line = await tab.waitFor(/\n[^\r\n]+\r?\n/, 10000);
    await skrt.appendFile(out, `${host},"${line.trim()}"\n`);
    await tab.disconnect();
  } catch (e) {
    await skrt.appendFile(out, `${host},"error: ${e.message}"\n`);
  }
}
skrt.log('Wrote', out);
