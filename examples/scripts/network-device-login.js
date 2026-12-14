// Logs in to a network device that asks for a username and password at a text prompt
// (common over Telnet and Serial), then turns off paging and shows the version.
await skrt.waitFor(/user(name)?:\s*$/i, 20000);
const user = skrt.session.username || (await skrt.prompt('Username'));
if (user === null) throw new Error('Cancelled');
await skrt.sendLine(user);

await skrt.waitFor(/password:\s*$/i, 10000);
const password = await skrt.prompt(`Password for ${user}@${skrt.session.host}`, { secret: true });
if (password === null) throw new Error('Cancelled');
await skrt.sendLine(password);

await skrt.waitFor(/[>#]\s*$/, 10000);
await skrt.sendLine('terminal length 0');
await skrt.waitFor(/[>#]\s*$/, 10000);
await skrt.sendLine('show version');
skrt.log('Logged in.');
