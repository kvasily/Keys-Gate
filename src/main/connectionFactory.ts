import type { SessionConfig } from '../shared/types';
import type { Connection, ConnectionHost } from './connection';
import { LocalConnection } from './localConnection';
import { RawConnection } from './rawConnection';
import { RdpConnection } from './rdpConnection';
import { RloginConnection } from './rloginConnection';
import { SerialConnection } from './serialConnection';
import { SshConnection } from './sshConnection';
import { TelnetConnection } from './telnetConnection';
import { Tn3270Connection } from './tn3270Connection';
import { Tn3270PrinterConnection } from './tn3270PrinterConnection';
import { FtpConnection } from './ftpConnection';
import { PacketTracerConnection } from './packetTracerConnection';

export function createConnection(
  id: string,
  session: SessionConfig,
  host: ConnectionHost,
  size: { cols: number; rows: number },
): Connection {
  switch (session.protocol) {
    case 'telnet': return new TelnetConnection(id, session, host, size);
    case 'raw': return new RawConnection(id, session, host, size);
    case 'rlogin': return new RloginConnection(id, session, host, size);
    case 'serial': return new SerialConnection(id, session, host, size);
    case 'local': return new LocalConnection(id, session, host, size);
    case 'rdp': return new RdpConnection(id, session, host, size);
    case 'tn3270': return session.tn3270?.printer ? new Tn3270PrinterConnection(id, session, host, size) : new Tn3270Connection(id, session, host, size);
    case 'ftp': return new FtpConnection(id, session, host, size);
    case 'packettracer': return new PacketTracerConnection(id, session, host, size, () => host.packetTracerCredentials?.() ?? null);
    default: return new SshConnection(id, session, host, size);
  }
}
