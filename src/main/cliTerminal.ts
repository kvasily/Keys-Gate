// Terminal input and output for the headless command line: stdout/stderr, and questions asked on
// the terminal (with typing hidden for passwords). Without a terminal, questions get no answer.
import { createInterface, type Interface } from 'node:readline';
import { Writable } from 'node:stream';
import type { CliIo } from './cli';

export function terminalIo(stdin = process.stdin, stdout: Writable = process.stdout, stderr: Writable = process.stderr): CliIo & { close(): void } {
  let rl: Interface | null = null;
  let muted = false;
  // Questions go to stderr so stdout stays clean for piping. Typing is echoed there too, unless muted.
  const echo = new Writable({
    write(chunk: Buffer, _enc, cb) { if (!muted) stderr.write(chunk); cb(); },
  });
  const line = (question: string, secret: boolean) => new Promise<string | null>((resolve) => {
    rl ??= createInterface({ input: stdin, output: echo, terminal: true });
    stderr.write(question);
    muted = secret;
    const onClose = () => resolve(null);
    rl.once('close', onClose);
    rl.question('', (answer) => {
      rl?.off('close', onClose);
      if (secret) stderr.write('\n');
      muted = false;
      resolve(answer);
    });
  });
  return {
    out: (data) => { stdout.write(data); },
    err: (text) => { stderr.write(text); },
    prompt: (question, secret) => (stdin.isTTY ? line(question, secret) : Promise.resolve(null)),
    close: () => { rl?.close(); rl = null; if (stdin.isTTY) stdin.pause(); },
  };
}
