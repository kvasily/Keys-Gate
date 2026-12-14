// Minimal typings for the parts of zmodem.js (Apache-2.0) that we use.
declare module 'zmodem.js' {
  type Octets = number[] | Uint8Array;
  namespace Zmodem {
    interface FileDetails { name: string; size?: number; mtime?: Date | number; mode?: number }
    interface Offer {
      get_details(): FileDetails;
      on(event: 'input', cb: (payload: number[]) => void): void;
      accept(opts?: unknown): Promise<void>;
      skip(): void;
    }
    interface Transfer {
      send(chunk: Octets): void;
      end(chunk?: Octets): Promise<void>;
    }
    interface Session {
      type: 'send' | 'receive';
      on(event: 'offer', cb: (offer: Offer) => void): void;
      on(event: 'session_end', cb: () => void): void;
      on(event: string, cb: (...args: unknown[]) => void): void;
      start(): void;
      abort(): void;
      close(): Promise<void>;
      send_offer(details: { name: string; size: number; mtime?: Date; mode?: number; files_remaining?: number; bytes_remaining?: number }): Promise<Transfer | undefined>;
      has_ended(): boolean;
    }
    interface Detection {
      confirm(): Session;
      deny(): void;
      is_valid(): boolean;
      get_session_role(): 'send' | 'receive';
    }
    class Sentry {
      constructor(opts: {
        to_terminal(octets: number[]): void;
        sender(octets: number[]): void;
        on_detect(detection: Detection): void;
        on_retract(): void;
      });
      consume(input: Octets): void;
      get_confirmed_session(): Session | null;
    }
  }
  export = Zmodem;
}
