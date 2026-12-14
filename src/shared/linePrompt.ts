// Reads answers to sign-in prompts typed in the terminal itself (instead of a dialog), so
// prompts such as one-time codes or MFA enrolment QR codes show as the host meant them.
// Pure: fed keystrokes, it returns what to echo and, once Enter or cancel is pressed, the result.

export interface LineEvent {
  /** Text to write to the terminal for this input. */
  echo: string;
  /** Set when the line is finished: the answer, or null when cancelled. */
  done?: { value: string | null };
}

export class LineReader {
  private chars: string[] = [];

  constructor(private readonly visible: boolean) {}

  get value(): string {
    return this.chars.join('');
  }

  feed(data: string): LineEvent {
    let echo = '';
    // Pasted text arrives in one chunk; bracketed-paste markers are dropped.
    const text = data.replace(/\x1b\[20[01]~/g, '');
    if (text.startsWith('\x1b') && text.length > 1) return { echo: '' }; // arrows, function keys
    for (const ch of text) {
      if (ch === '\r' || ch === '\n') return { echo: echo + '\r\n', done: { value: this.value } };
      if (ch === '\x03' || ch === '\x1b') return { echo: echo + '^C\r\n', done: { value: null } };
      if (ch === '\x7f' || ch === '\b') {
        if (this.chars.length) { this.chars.pop(); if (this.visible) echo += '\b \b'; }
      } else if (ch === '\x15') { // Ctrl+U: clear the line
        if (this.visible) echo += '\b \b'.repeat(this.chars.length);
        this.chars = [];
      } else if (ch >= ' ') {
        this.chars.push(ch);
        if (this.visible) echo += ch; // hidden answers echo nothing, like a terminal password prompt
      }
    }
    return { echo };
  }
}

/** Turns host text into terminal lines (LF to CRLF), keeping block characters as sent. */
export function promptText(text: string): string {
  return text.replace(/\r?\n/g, '\r\n');
}
