// Wraps a network transport in TLS for Telnet and Raw TCP sessions. A certificate signed by a
// trusted authority for the right name is accepted silently. Otherwise, when the session allows
// it, the certificate is handled like an SSH host key: its SHA-256 fingerprint is shown, and
// remembered if the user says so. Electron-free.
import { createHash, randomUUID } from 'node:crypto';
import { connect as tlsConnect, type PeerCertificate, type TLSSocket } from 'node:tls';
import { checkHostKey } from '../shared/knownHosts';
import type { SessionConfig } from '../shared/types';
import type { ConnectionHost } from './connection';
import { CONNECT_TIMEOUT_MS, type Transport } from './transport';

export const TLS_KEY_TYPE = 'tls-certificate';

/** SHA256:base64 of the DER certificate, the same style as SSH fingerprints. */
export function certificateFingerprint(der: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(der).digest('base64').replace(/=+$/, '');
}

export interface TlsDetails {
  protocol: string;
  cipher: string;
  subject: string;
  trusted: boolean;
}

/** A readable reason for Node's certificate error codes. */
export function describeCertError(code: string): string {
  switch (code) {
    case '': return `it was issued for a different name`;
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN': return 'it is self-signed';
    case 'CERT_HAS_EXPIRED': return 'it has expired';
    case 'CERT_NOT_YET_VALID': return 'it is not valid yet';
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'UNABLE_TO_GET_ISSUER_CERT':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE': return 'its issuer is not known';
    default: return code;
  }
}

function subjectOf(cert: PeerCertificate): string {
  const cn = cert.subject?.CN;
  return (Array.isArray(cn) ? cn[0] : cn) || 'unknown subject';
}

/** Starts TLS over an open transport and checks the server certificate. */
export async function wrapTls(
  t: Transport,
  session: SessionConfig,
  host: ConnectionHost,
  progress: (m: string) => void,
): Promise<{ transport: Transport; details: TlsDetails }> {
  const opts = session.tls ?? { enabled: true };
  const servername = opts.serverName?.trim() || session.host;
  progress('Starting TLS...');
  const sock: TLSSocket = await new Promise((resolve, reject) => {
    const s = tlsConnect({
      socket: t.sock as import('node:net').Socket,
      // An IP address can't be sent as SNI.
      servername: /^[\d.]+$|:/.test(servername) ? undefined : servername,
      rejectUnauthorized: false,
    });
    const timer = setTimeout(() => { s.destroy(); reject(new Error('The TLS handshake timed out.')); }, CONNECT_TIMEOUT_MS);
    s.once('secureConnect', () => { clearTimeout(timer); s.off('error', fail); resolve(s); });
    const fail = (err: Error) => { clearTimeout(timer); reject(new Error(`TLS failed: ${err.message}`)); };
    s.once('error', fail);
  });
  const close = () => { sock.destroy(); t.close(); };
  try {
    const cert = sock.getPeerCertificate();
    if (!cert || !cert.raw) throw new Error('The server sent no TLS certificate.');
    let trusted = sock.authorized;
    if (trusted) {
      const { checkServerIdentity } = await import('node:tls');
      if (checkServerIdentity(servername, cert)) trusted = false;
    }
    if (!trusted) {
      const reason = describeCertError(sock.authorizationError ? String(sock.authorizationError) : '');
      if (!opts.allowUntrusted) throw new Error(`The server's TLS certificate is not trusted (${reason}).`);
      const fingerprint = certificateFingerprint(cert.raw);
      const verdict = checkHostKey(host.knownHosts(), session.host, session.port, TLS_KEY_TYPE, fingerprint);
      if (verdict.kind !== 'trusted') {
        const decision = await host.askHostKey({
          requestId: randomUUID(),
          host: session.host,
          port: session.port,
          keyType: TLS_KEY_TYPE,
          certificate: { subject: subjectOf(cert), reason },
          fingerprint,
          previousFingerprint: verdict.kind === 'changed' ? verdict.previous.fingerprint : undefined,
        });
        if (decision === 'reject') throw new Error('The TLS certificate was rejected.');
        if (decision === 'accept-save') host.trustHostKey(session.host, session.port, TLS_KEY_TYPE, fingerprint);
      }
    }
    const details = { protocol: sock.getProtocol() ?? 'TLS', cipher: sock.getCipher()?.name ?? '', subject: subjectOf(cert), trusted };
    return { transport: { sock, close }, details };
  } catch (err) {
    close();
    throw err;
  }
}
