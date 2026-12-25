/**
 * Printer transports (ADR 0002 spike). The renderer produces a TSPL string;
 * a transport moves it to "the printer": PreviewTransport just keeps it (Expo
 * Go, tests, on-screen preview), TcpTransport streams it to a LAN label
 * printer on the raw-print port via react-native-tcp-socket.
 */

export interface PrinterTransport {
  readonly kind: string;
  send(payload: string): Promise<void>;
}

/**
 * Thrown when the react-native-tcp-socket NATIVE module is unavailable —
 * i.e. running in Expo Go instead of a dev build. The UI catches this type
 * to say "printing needs the dev build — showing preview".
 */
export class PrinterUnavailableError extends Error {
  constructor(message = 'react-native-tcp-socket native module unavailable (Expo Go?)') {
    super(message);
    this.name = 'PrinterUnavailableError';
  }
}

/** Resolves immediately and keeps the last payload for on-screen preview. */
export class PreviewTransport implements PrinterTransport {
  readonly kind = 'preview';
  lastPayload: string | null = null;

  async send(payload: string): Promise<void> {
    this.lastPayload = payload;
  }
}

// Minimal structural types for the slice of react-native-tcp-socket we use.
interface TcpSocketLike {
  write(data: string, encoding?: string, callback?: (error?: Error | null) => void): void;
  destroy(): void;
  on(event: string, listener: (arg?: unknown) => void): void;
}

interface TcpModuleLike {
  createConnection(options: { host: string; port: number }, callback: () => void): TcpSocketLike;
}

/**
 * Lazily requires react-native-tcp-socket. It is a native module that Expo Go
 * does not bundle — evaluating it there throws, which we normalize into the
 * typed PrinterUnavailableError so callers can fall back to preview mode.
 */
function loadTcpModule(): TcpModuleLike {
  let mod: unknown;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    mod = require('react-native-tcp-socket');
  } catch {
    throw new PrinterUnavailableError();
  }
  const resolved = (mod as { default?: unknown } | null)?.default ?? mod;
  if (!resolved || typeof (resolved as TcpModuleLike).createConnection !== 'function') {
    throw new PrinterUnavailableError();
  }
  return resolved as TcpModuleLike;
}

/** Raw TCP transport for LAN label printers (JetDirect port 9100). */
export class TcpTransport implements PrinterTransport {
  readonly kind = 'tcp';

  constructor(
    private readonly host: string,
    private readonly port: number = 9100,
    private readonly timeoutMs: number = 8000,
  ) {}

  async send(payload: string): Promise<void> {
    const tcp = loadTcpModule();
    await new Promise<void>((resolve, reject) => {
      let socket: TcpSocketLike | null = null;
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket?.destroy();
        } catch {
          // Already closed.
        }
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(
        () => finish(new Error(`Printer ${this.host}:${this.port} timed out`)),
        this.timeoutMs,
      );
      try {
        socket = tcp.createConnection({ host: this.host, port: this.port }, () => {
          socket?.write(payload, 'utf8', (error) => finish(error ?? undefined));
        });
        socket.on('error', (error) =>
          finish(error instanceof Error ? error : new Error(String(error))),
        );
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
}
