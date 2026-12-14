// Logs in to a network device that asks for a username and password at a text prompt
// (common over Telnet and Serial), then turns off paging and shows the version.
await kg.waitFor(/user(name)?:\s*$/i, 20000);
const user = kg.session.username || (await kg.prompt('Username'));
if (user === null) throw new Error('Cancelled');
await kg.sendLine(user);

await kg.waitFor(/password:\s*$/i, 10000);
const password = await kg.prompt(`Password for ${user}@${kg.session.host}`, { secret: true });
if (password === null) throw new Error('Cancelled');
await kg.sendLine(password);

await kg.waitFor(/[>#]\s*$/, 10000);
await kg.sendLine('terminal length 0');
await kg.waitFor(/[>#]\s*$/, 10000);
await kg.sendLine('show version');
kg.log('Logged in.');
