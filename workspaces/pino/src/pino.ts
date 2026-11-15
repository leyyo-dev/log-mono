import {
  config,
  LogDropReport,
  LogWriterProvider,
  LogWriterSetup,
  type LogDroppedLines,
  type LogFormat,
  type LogLine,
  type LogWriterSetupOptions,
  type ProviderFactory,
} from '@leyyo/core';
import { pino, type DestinationStream } from 'pino';
import {
  DEFAULT_PINO_FLUSH_TIMEOUT_MS,
  DEFAULT_PINO_MAX_BUFFER_BYTES,
  LogPinoConfig,
} from './config/pino.config.ts';
import { PinoStreamFailedError } from './pino-stream-failed.error.ts';

/** pino's transport options: one target, several targets or a pipeline, run in worker threads. */
export type PinoTransportOptions = Parameters<typeof pino.transport>[0];

/** How pino writes: through transports, or to a destination. */
export interface PinoWriterOptions {
  /** pino transports (`pino.transport`): targets in worker threads, several at once. */
  readonly transport?: PinoTransportOptions;
  /**
   * Where to write when there is no transport: a stream, a file path or a file descriptor;
   * stdout (descriptor 1) by default, written asynchronously by `pino.destination`.
   */
  readonly destination?: DestinationStream | string | number;
  /** Writes synchronously instead (`pino.destination`'s `sync`); false by default. */
  readonly sync?: boolean;
  /**
   * How many bytes may wait in memory while the destination or transport does not keep up (a
   * blocked log agent, a slow disk, a stalled worker); lines beyond it are dropped, counted
   * (`dropped`) and reported on stderr at most once a minute. For `pino.destination` it is
   * SonicBoom's `maxLength`; for a transport or a stream, the bytes written after it signalled
   * backpressure (`write` returned false) until it drains. `LOG_PINO_MAX_BUFFER_BYTES`, 16 MiB by
   * default.
   */
  readonly maxBufferBytes?: number;
  /**
   * The longest wait of `flush()`, in milliseconds: a transport whose worker never answers would
   * keep the caller (the stop of the application, the end of a task) waiting forever. The lines it
   * still holds then may be lost. `LOG_PINO_FLUSH_TIMEOUT_MS`, 10 seconds by default; `0` waits
   * as long as the stream takes.
   */
  readonly flushTimeoutMs?: number;
}

/** Options a pino writer setup collects. */
export interface PinoWriterSetupOptions extends LogWriterSetupOptions {
  readonly pino?: PinoWriterOptions;
}

/** The setup of `PinoWriterProvider`. */
export class PinoWriterSetup extends LogWriterSetup<PinoWriterProvider, PinoWriterSetupOptions> {
  /** How pino writes: transports, or a destination. */
  pino(options: PinoWriterOptions): this {
    return this.set('pino', options);
  }
}

/** The part of SonicBoom (`pino.destination`) the writer sets: its buffer limit. */
interface Bounded {
  maxLength: number;
}

/** A stream's `write` as Node streams have it: false when the stream holds too much. */
interface Writing {
  write(chunk: string): unknown;
}

/** The part of a stream the writer listens to for backpressure. */
interface Draining {
  once(event: 'drain', listener: () => void): unknown;
}

/** A stream that can be flushed, as pino's destinations and transports can. */
interface Flushable {
  flush(callback: (error?: Error | null) => void): void;
}

/**
 * Writes log lines with pino's writing machinery: its fast asynchronous destination
 * (`pino.destination`) and its transports (`pino.transport`: several targets at once, in worker
 * threads off the main loop). Leyyo builds and masks every line in the active schema; pino only
 * writes it, so a line is exactly the schema's JSON. JSON only.
 * `PinoWriterProvider.create().pino({ transport: { target: 'pino/file' } }).attach()`.
 */
/**
 * Swallows errors of stderr once the writer reports on it: a stderr that fails too must not end
 * the process through an 'error' event without a listener. Added once per process.
 */
const ignoreStderrError = (): void => undefined;

/**
 *
 */
export class PinoWriterProvider extends LogWriterProvider<DestinationStream> {
  readonly formats: readonly LogFormat[] = ['json'];
  readonly native: DestinationStream;
  /** The error the stream failed with; nothing is written to it any more. */
  private _failure: unknown;
  private _isBroken = false;
  /** The system code of the failure (`ENOSPC`), safe to show in the warning. */
  private _reason = '';
  /** `maxBufferBytes` of the options; the config's value (or the default) otherwise. */
  private readonly _maxBufferBytes: number | undefined;
  /** `flushTimeoutMs` of the options; the config's value (or the default) otherwise. */
  private readonly _flushTimeoutMs: number | undefined;
  /** The limit in use; final once it came from the options or the loaded config. */
  private _limitBytes = DEFAULT_PINO_MAX_BUFFER_BYTES;
  private _isLimitFinal = false;
  /** The destination the writer built; it drops past `maxLength` itself and says so ('drop'). */
  private readonly _sonic: Bounded | undefined;
  /** Bytes written since the stream signalled backpressure; undefined while it keeps up. */
  private _waitingBytes: number | undefined;
  private _isDrainArmed = false;
  private readonly _drops: LogDropReport;
  private readonly _onDrain = (): void => {
    this._isDrainArmed = false;
    this._waitingBytes = undefined;
  };

  /** The setup of a pino writer: `.pino(...)`, `.writer(...)`, `.attach()`. */
  static create(name?: string): PinoWriterSetup {
    const factory: ProviderFactory<PinoWriterProvider, PinoWriterSetupOptions> = (o, n) =>
      new PinoWriterProvider(n, o);
    return new PinoWriterSetup(name, factory);
  }

  /** Takes the Leyyo options of a log writer and how pino writes. */
  protected constructor(name: string | undefined, options: Readonly<PinoWriterSetupOptions>) {
    super('pino', name, options.writer);
    const { transport, destination, sync, maxBufferBytes, flushTimeoutMs } = options.pino ?? {};
    this._maxBufferBytes = maxBufferBytes;
    this._flushTimeoutMs = flushTimeoutMs;
    this._refreshLimit();
    this._drops = new LogDropReport(this.label, destination === 2);
    if (transport !== undefined) {
      // thread-stream keeps what does not fit its shared buffer in memory without a limit and has
      // no option for one: the writer bounds it by its backpressure (`write`, 'drain').
      this.native = pino.transport(transport);
    } else if (typeof destination === 'object') {
      this.native = destination;
    } else {
      const sonic = pino.destination({
        dest: destination ?? 1,
        sync: sync ?? false,
        maxLength: this._limitBytes,
      });
      // SonicBoom drops a write that would pass `maxLength` and emits it as 'drop'.
      sonic.on('drop', (data: unknown) => {
        this._drops.add(1, Buffer.byteLength(String(data)), this._limitBytes);
      });
      // SonicBoom keeps the option as its `maxLength` property and reads it on every write; its
      // types do not declare the property.
      this._sonic = sonic as unknown as Bounded;
      this.native = sonic;
    }
    // pino handles only EPIPE itself and re-emits every other stream error (ENOSPC, EACCES, a
    // transport worker that died); without a listener it would end the process.
    const events = this.native as Partial<Pick<NodeJS.EventEmitter, 'on'>>;
    events.on?.call(this.native, 'error', (e: unknown) => {
      if (!this._isBroken) {
        this._isBroken = true;
        this._failure = e;
        const code = (e as { code?: unknown } | null)?.code;
        this._reason = typeof code === 'string' ? code : 'unknown';
      }
    });
  }

  /** The lines dropped because the destination or transport did not keep up. */
  get dropped(): LogDroppedLines {
    return this._drops.counts;
  }

  /** Waits until pino has written what it holds. */
  override flush(): Promise<void> {
    const stream = this.native as Partial<Flushable>;
    if (this._isBroken || typeof stream.flush !== 'function') {
      return Promise.resolve();
    }
    const timeoutMs = this._flushTimeoutOf();
    return new Promise((resolve) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this._reportTimeout(timeoutMs);
              resolve();
            }, timeoutMs)
          : undefined;
      timer?.unref();
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      try {
        stream.flush?.(done);
      } catch {
        // A destination that is not ready yet has nothing to flush.
        done();
      }
    });
  }

  /**
   * Reports a flush that timed out on stderr. A stderr that fails too must neither throw in the
   * timer (an uncaught exception) nor end the process through an 'error' event without a
   * listener, so the write is guarded like the drop report's.
   */
  private _reportTimeout(timeoutMs: number): void {
    const stderr = process.stderr;
    // stderr reports a failed write as an 'error' event after the write returned, so the
    // listener stays; a write that throws at once is caught.
    if (!stderr.listeners('error').includes(ignoreStderrError)) {
      stderr.on('error', ignoreStderrError);
    }
    try {
      stderr.write(
        `[${this.label}] log flush timed out after ${String(timeoutMs)} ms; lines it held may be lost\n`,
      );
    } catch {
      // Nothing is left to report on.
    }
  }

  /** The longest wait of a flush: the options, the config once loaded, else the default. */
  private _flushTimeoutOf(): number {
    if (this._flushTimeoutMs !== undefined) {
      return this._flushTimeoutMs;
    }
    try {
      return config.isLoaded
        ? config.get(LogPinoConfig).flushTimeoutMs
        : DEFAULT_PINO_FLUSH_TIMEOUT_MS;
    } catch {
      return DEFAULT_PINO_FLUSH_TIMEOUT_MS;
    }
  }

  protected write(line: LogLine): void {
    if (this._isBroken) {
      // The logger writes the line to the console instead and warns once.
      throw PinoStreamFailedError.from(this._failure, `The pino stream failed (${this._reason})`, {
        reason: this._reason,
      });
    }
    if (!this._isLimitFinal) {
      this._refreshLimit();
    }
    const text = `${this.json(line)}\n`;
    if (this._sonic !== undefined) {
      this.native.write(text);
      return;
    }
    let bytes = 0;
    if (this._waitingBytes !== undefined) {
      bytes = Buffer.byteLength(text);
      if (this._waitingBytes + bytes > this._limitBytes) {
        this._drops.add(1, bytes, this._limitBytes);
        return;
      }
    }
    // `DestinationStream` declares no result; streams return false when they hold too much.
    const writing: Writing = this.native;
    const isAccepted = writing.write(text) !== false;
    if (isAccepted) {
      this._waitingBytes = undefined;
      return;
    }
    const stream = this.native as Partial<Draining>;
    if (typeof stream.once !== 'function') {
      // A stream that never says when it drained is not bounded by the writer.
      return;
    }
    this._waitingBytes = (this._waitingBytes ?? 0) + bytes;
    if (!this._isDrainArmed) {
      this._isDrainArmed = true;
      stream.once('drain', this._onDrain);
    }
  }

  /**
   * Takes the limit from the options, else from the config once it is loaded, else the default;
   * a value below 1 is the default. Writers are attached before the config loads, so the writer
   * looks again on every write until the limit is final.
   */
  private _refreshLimit(): void {
    let limit = this._maxBufferBytes;
    let isFinal = limit !== undefined;
    if (limit === undefined && config.isLoaded) {
      isFinal = true;
      try {
        limit = config.get(LogPinoConfig).maxBufferBytes;
      } catch {
        limit = undefined;
      }
    }
    this._limitBytes = limit !== undefined && limit >= 1 ? limit : DEFAULT_PINO_MAX_BUFFER_BYTES;
    this._isLimitFinal = isFinal;
    if (this._sonic !== undefined) {
      this._sonic.maxLength = this._limitBytes;
    }
  }
}
