// Records what you type in a session, and the prompts you answered, as a script that does the
// same again: wait for each prompt, then send the same line. Pure, so testable.
import { EscapeStripper } from './productivity';

const SECRET_PROMPT = /(password|passphrase|passcode|secret|pin)\s*[:?]?\s*$/i;

export class ScriptRecorder {
  private output = '';
  private stripper = new EscapeStripper();
  private decoder = new TextDecoder();
  private line = '';
  private prompt = '';
  private readonly steps: string[] = [];
  readonly startedAt = new Date();

  constructor(readonly sessionName: string) {}

  /** Output from the session. */
  onOutput(data: Uint8Array): void {
    this.output = (this.output + this.stripper.push(this.decoder.decode(data, { stream: true }))).slice(-4096);
  }

  /** What was typed. */
  onInput(text: string): void {
    for (const ch of text) {
      if (!this.line && !this.prompt) this.prompt = lastLine(this.output);
      if (ch === '\r' || ch === '\n') {
        this.finishLine();
      } else if (ch === '\x7f' || ch === '\b') {
        this.line = this.line.slice(0, -1);
      } else if (ch < ' ' || ch === '\x1b') {
        // A control key (Ctrl+C, Tab, arrows...): send it as it is.
        this.flushPartial();
        this.steps.push(`await skrt.send(${JSON.stringify(ch)});`);
        this.prompt = '';
      } else {
        this.line += ch;
      }
    }
  }

  get stepCount(): number {
    return this.steps.length + (this.line ? 1 : 0);
  }

  /** The recorded script. */
  toScript(): string {
    this.flushPartial();
    const head = [
      `// Recorded in ${this.sessionName} on ${this.startedAt.toLocaleString()}.`,
      '// Each step waits for the prompt that was on screen, then sends what was typed.',
      '// Edit the timeouts (in ms) or the prompts to suit.',
      '',
    ];
    return head.concat(this.steps).join('\n') + '\n';
  }

  private finishLine(): void {
    const prompt = this.prompt.trim();
    const wait = prompt ? `await skrt.waitFor(${JSON.stringify(prompt)}, 30000);` : null;
    if (wait) this.steps.push(wait);
    if (prompt && SECRET_PROMPT.test(prompt)) {
      // Never write a typed password into the file.
      this.steps.push(`await skrt.sendLine(await skrt.prompt(${JSON.stringify(prompt)}, { secret: true }));`);
    } else {
      this.steps.push(`await skrt.sendLine(${JSON.stringify(this.line)});`);
    }
    this.line = '';
    this.prompt = '';
    this.output = '';
  }

  private flushPartial(): void {
    if (!this.line) return;
    this.steps.push(`await skrt.send(${JSON.stringify(this.line)});`);
    this.line = '';
  }
}

function lastLine(text: string): string {
  const i = text.lastIndexOf('\n');
  return (i < 0 ? text : text.slice(i + 1)).slice(-80);
}
