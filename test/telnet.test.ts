import { describe, expect, it } from 'vitest';
import {
  DO, DONT, IAC, OPT_ECHO, OPT_NAWS, OPT_SGA, OPT_TTYPE, SB, SE, TelnetCodec, WILL, WONT, rloginHandshake, rloginWindowSize,
} from '../src/shared/telnet';

const codec = () => new TelnetCodec({ terminalType: 'xterm-256color', cols: 80, rows: 24 });
const bytes = (...b: number[]) => Uint8Array.from(b);

describe('TelnetCodec', () => {
  it('encodes binary transfer data: IAC doubled, CR followed by NUL', () => {
    expect(codec().encodeBinary(bytes(1, IAC, 13, 10, 13, 65))).toEqual(bytes(1, IAC, IAC, 13, 0, 10, 13, 0, 65));
  });
  it('offers TTYPE and NAWS and asks for SGA and ECHO on start', () => {
    const c = codec();
    c.start();
    expect([...c.takeOutgoing()]).toEqual([IAC, WILL, OPT_TTYPE, IAC, WILL, OPT_NAWS, IAC, DO, OPT_SGA, IAC, DO, OPT_ECHO]);
  });

  it('strips commands from data and unescapes IAC IAC', () => {
    const c = codec();
    const out = c.receive(bytes(104, IAC, WILL, OPT_ECHO, 105, IAC, IAC, 106));
    expect([...out]).toEqual([104, 105, IAC, 106]);
    expect(c.serverEchoes).toBe(true);
  });

  it('handles commands split across chunks', () => {
    const c = codec();
    expect([...c.receive(bytes(65, IAC))]).toEqual([65]);
    expect([...c.receive(bytes(DO))]).toEqual([]);
    expect([...c.receive(bytes(OPT_NAWS, 66))]).toEqual([66]);
    expect([...c.takeOutgoing()]).toEqual([IAC, SB, OPT_NAWS, 0, 80, 0, 24, IAC, SE]);
  });

  it('answers a terminal type request', () => {
    const c = codec();
    c.receive(bytes(IAC, DO, OPT_TTYPE, IAC, SB, OPT_TTYPE, 1, IAC, SE));
    const name = [...new TextEncoder().encode('XTERM-256COLOR')];
    expect([...c.takeOutgoing()]).toEqual([IAC, SB, OPT_TTYPE, 0, ...name, IAC, SE]);
  });

  it('refuses unknown options and sends NAWS updates on resize', () => {
    const c = codec();
    c.receive(bytes(IAC, DO, 39, IAC, WILL, 42, IAC, DO, OPT_NAWS));
    c.takeOutgoing();
    expect([...c.takeOutgoing()]).toEqual([]);
    const c2 = codec();
    c2.receive(bytes(IAC, DO, 39, IAC, WILL, 42));
    expect([...c2.takeOutgoing()]).toEqual([IAC, WONT, 39, IAC, DONT, 42]);
    c.resize(255, 50);
    expect([...c.takeOutgoing()]).toEqual([IAC, SB, OPT_NAWS, 0, IAC, IAC, 0, 50, IAC, SE]);
  });

  it('encodes Enter as CR NUL and escapes IAC', () => {
    const c = codec();
    expect([...c.encode(bytes(97, 13, IAC))]).toEqual([97, 13, 0, IAC, IAC]);
    expect([...c.encode(bytes(13, 10))]).toEqual([13, 10]);
  });

  it('turns CR NUL from the server into CR', () => {
    expect([...codec().receive(bytes(13, 0, 65))]).toEqual([13, 65]);
  });
});

describe('rlogin', () => {
  it('builds the handshake and window size message', () => {
    expect(new TextDecoder().decode(rloginHandshake('me', 'root', 'xterm'))).toBe('\0me\0root\0xterm/38400\0');
    expect([...rloginWindowSize(132, 43)]).toEqual([0xff, 0xff, 0x73, 0x73, 0, 43, 0, 132, 0, 0, 0, 0]);
  });
});
