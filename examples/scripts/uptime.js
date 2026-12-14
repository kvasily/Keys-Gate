// Runs a couple of commands and reports the uptime in the script panel.
await skrt.waitFor(/[$#>] $/, 15000);
await skrt.sendLine('uname -a');
await skrt.waitFor(/[$#>] $/, 10000);
await skrt.sendLine('uptime');
const line = await skrt.waitFor(/up .*/, 10000);
skrt.log(`${skrt.session.name}: ${line}`);
