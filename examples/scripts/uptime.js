// Runs a couple of commands and reports the uptime in the script panel.
await kg.waitFor(/[$#>] $/, 15000);
await kg.sendLine('uname -a');
await kg.waitFor(/[$#>] $/, 10000);
await kg.sendLine('uptime');
const line = await kg.waitFor(/up .*/, 10000);
kg.log(`${kg.session.name}: ${line}`);
