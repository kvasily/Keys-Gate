// A tiny local SSH server for trying the client without a real host.
// Usage: node scripts/dev-ssh-server.mjs [port]   then connect to 127.0.0.1 as demo / demo.
// It is a toy line-echo shell, not a real shell, allows port forwarding (direct-tcpip), and serves SFTP from a temp folder. Development only.
import { connect } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ssh2 from 'ssh2';
import { serveSftp } from './lib/fs-sftp.mjs';

const { Server, utils } = ssh2;
const port = Number(process.argv[2] ?? 2222);
const hostKey = utils.generateKeyPairSync('ed25519').private;
// SFTP serves a scratch folder so nothing real is touched.
const sftpRoot = join(tmpdir(), 'securekeyrt-dev-sftp');
mkdirSync(join(sftpRoot, 'docs'), { recursive: true });
writeFileSync(join(sftpRoot, 'readme.txt'), 'Files here live in ' + sftpRoot + '\n');

new Server({ hostKeys: [hostKey] }, (client) => {
  client
    .on('authentication', (ctx) => {
      if (ctx.username === 'demo' && ctx.method === 'password' && ctx.password === 'demo') return ctx.accept();
      ctx.reject(['password']);
    })
    .on('ready', () => {
      // Local and SOCKS forwards from the client arrive as direct-tcpip channels.
      client.on('tcpip', (accept, reject, info) => {
        const sock = connect(info.destPort, info.destIP);
        sock.once('connect', () => {
          const ch = accept();
          sock.pipe(ch).pipe(sock);
        });
        sock.once('error', () => reject());
      });
      client.on('session', (accept) => {
        const session = accept();
        let size = '80x24';
        session.on('pty', (ok, _no, info) => { size = `${info.cols}x${info.rows}`; ok?.(); });
        session.on('window-change', (ok, _no, info) => { size = `${info.cols}x${info.rows}`; ok?.(); });
        session.on('sftp', (ok) => serveSftp(ok(), sftpRoot));
        session.on('shell', (ok) => {
          const s = ok();
          const prompt = () => s.write('\x1b[1;36mdemo\x1b[0m@\x1b[1;33mdev\x1b[0m$ ');
          s.write('\x1b[1mSecureKeyRT dev server.\x1b[0m Try: \x1b[32mcolors\x1b[0m, \x1b[32msize\x1b[0m, \x1b[32mexit\x1b[0m\r\n');
          prompt();
          let line = '';
          s.on('data', (buf) => {
            for (const ch of buf.toString()) {
              if (ch === '\r') {
                s.write('\r\n');
                const cmd = line.trim();
                line = '';
                if (cmd === 'exit') { s.exit(0); return s.end(); }
                if (cmd === 'size') s.write(`${size}\r\n`);
                else if (cmd === 'colors') {
                  for (let i = 0; i < 16; i++) s.write(`\x1b[48;5;${i}m  `);
                  s.write('\x1b[0m\r\n');
                } else if (cmd) s.write(`you typed: ${cmd}\r\n`);
                prompt();
              } else if (ch === '\x7f') {
                if (line) { line = line.slice(0, -1); s.write('\b \b'); }
              } else if (ch >= ' ') {
                line += ch;
                s.write(ch);
              }
            }
          });
        });
      });
    })
    .on('error', () => {});
}).listen(port, '127.0.0.1', () => console.log(`Dev SSH server on 127.0.0.1:${port} (user demo, password demo); SFTP root ${sftpRoot}`));
