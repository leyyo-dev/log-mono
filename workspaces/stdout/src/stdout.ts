import type { Writable } from 'node:stream';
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
import {
  DEFAULT_STDOUT_FLUSH_TIMEOUT_MS,
  DEFAULT_STDOUT_MAX_BACKLOG_BYTES,
  LogStdoutConfig,
} from './config/stdout.config.ts';

/** Options of `.stdout(...)`. */
export interface StdoutOptions {
  /** Where lines go; `process.stdout` by default. */
  readonly stream?: Writable;
  /**
   * Lines wait in a buffer and are written together on the next turn of the event loop (or when
   * the buffer passes 64 KB); true by default. Node writes to pipes (a container's stdout)
   * synchronously, so this keeps the writes off the request path.
   */
  readonly isBuffered?: boolean;
  /**
   * How many bytes the writer keeps while the stream does not take more (its `write` returned
   * false) until it drains; lines beyond it are dropped, counted (`dropped`) and reported on stderr
   * at most once a minute. `LOG_STDOUT_MAX_BACKLOG_BYTES`, 16 MiB by default.
   */
  readonly maxBacklogBytes?: number;
  /**
   * The longest wait of `flush()` for the stream to drain, in milliseconds; what the stream still
   * holds then may be lost. `LOG_STDOUT_FLUSH_TIMEOUT_MS`, 5 seconds by default; `0` waits as long
   * as the stream takes.
   */
  readonly flushTimeoutMs?: number;
}

/** Options a stdout writer setup collects. */
export interface StdoutWriterSetupOptions extends LogWriterSetupOptions {
  readonly stdout?: StdoutOptions;
}

/** The setup of `StdoutWriterProvider`. */
export class StdoutWriterSetup extends LogWriterSetup<
  StdoutWriterProvider,
  StdoutWriterSetupOptions
> {
  /** The stream and its buffering. */
  stdout(options: StdoutOptions): this {
    return this.set('stdout', options);
  }
}

const MAX_BUFFER = 64 * 1024;

/**
 * Swallows errors of stderr once the writer reports on it: a stderr that fails too must not end
 * the process through an 'error' event without a listener. Added once per process.
 */
const ignoreStderrError = (): void => undefined;

/**
 * The writers of each stream. One 'error' listener per stream tells them all, so writers created
 * again and again (tests, hot reload) never pile listeners on the shared `process.stdout`, and the
 * stream does not keep replaced writers alive.
 */
const writersOf = new WeakMap<Writable, Set<WeakRef<StdoutWriterProvider>>>();

/**
 * Writes one line per record, JSON or text, to stdout (or another stream): what a container
 * platform collects: `StdoutWriterProvider.create().attach()`.
 */
export class StdoutWriterProvider extends LogWriterProvider<Writable> {
  readonly formats: readonly LogFormat[] = ['json', 'text'];
  readonly native: Writable;
  private readonly _isBuffered: boolean;
  private _buffer: string[] = [];
  private _size = 0;
  private _scheduled: NodeJS.Immediate | undefined;
  /** Set once the stream failed: nothing is written to it any more. */
  private _isBroken = false;
  /** Set while the stream does not take more: from a `write` that returned false to 'drain'. */
  private _isWaiting = false;
  /** What waits for the stream to drain; at most `maxBacklogBytes`. */
  private _backlog: string[] = [];
  private _backlogBytes = 0;
  /** `maxBacklogBytes` of the options; the config's value (or the default) otherwise. */
  private readonly _maxBacklogBytes: number | undefined;
  /** `flushTimeoutMs` of the options; the config's value (or the default) otherwise. */
  private readonly _flushTimeoutMs: number | undefined;
  private readonly _drops: LogDropReport;
  private readonly _onDrain = (): void => {
    this._isWaiting = false;
    const chunk = this._backlog.join('');
    this._backlog = [];
    this._backlogBytes = 0;
    if (chunk !== '' && !this._isBroken) {
      this._send(chunk);
    }
    this._disarmExitWhenIdle();
  };
  /** Set while `_onExit` listens to the process's 'exit'. */
  private _isExitArmed = false;
  /** Writes what is still buffered when the process ends; on `exit` only while lines wait. */
  private readonly _onExit = (): void => {
    this._disarmExit();
    // The process ends: what waits for a drain is handed to the stream as it is.
    this._isWaiting = false;
    this.native.off('drain', this._onDrain);
    if (this._backlog.length > 0 && !this._isBroken) {
      const chunk = this._backlog.join('');
      this._backlog = [];
      this._backlogBytes = 0;
      this.native.write(chunk);
    }
    this._drain();
  };

  /** The setup of a stdout writer: `.stdout(...)`, `.writer(...)`, `.attach()`. */
  static create(name?: string): StdoutWriterSetup {
    const factory: ProviderFactory<StdoutWriterProvider, StdoutWriterSetupOptions> = (o, n) =>
      new StdoutWriterProvider(n, o);
    return new StdoutWriterSetup(name, factory);
  }

  /** Writes to the given stream, or to `process.stdout`. */
  protected constructor(name: string | undefined, options: Readonly<StdoutWriterSetupOptions>) {
    super('stdout', name, options.writer);
    const stream = options.stdout?.stream;
    this.native = stream ?? process.stdout;
    this._isBuffered = options.stdout?.isBuffered ?? true;
    this._maxBacklogBytes = options.stdout?.maxBacklogBytes;
    this._flushTimeoutMs = options.stdout?.flushTimeoutMs;
    this._drops = new LogDropReport(this.label, this.native === process.stderr);
    // A broken pipe (`node app | head`) or a full disk must not crash the process: the writer
    // stops writing; only errors other than EPIPE are reported, once, on stderr.
    StdoutWriterProvider._watch(this);
  }

  /** The lines dropped because the stream did not keep up. */
  get dropped(): LogDroppedLines {
    return this._drops.counts;
  }

  /** Adds the writer to its stream's writers; the first one adds the stream's 'error' listener. */
  private static _watch(writer: StdoutWriterProvider): void {
    const stream = writer.native;
    let writers = writersOf.get(stream);
    if (writers === undefined) {
      const all = new Set<WeakRef<StdoutWriterProvider>>();
      writers = all;
      writersOf.set(stream, all);
      stream.on('error', (e: unknown) => {
        for (const ref of all) {
          const live = ref.deref();
          if (live === undefined) {
            all.delete(ref);
          } else {
            live._fail(e);
          }
        }
      });
    } else {
      for (const ref of writers) {
        if (ref.deref() === undefined) {
          writers.delete(ref);
        }
      }
    }
    writers.add(new WeakRef(writer));
  }

  /**
   * Writes the buffered lines and waits until the stream took them and the backlog: until it
   * drains with nothing left, fails or closes, at most `flushTimeoutMs` (5 seconds by default;
   * `0` waits as long as the stream takes).
   */
  override flush(): Promise<void> {
    this._drain();
    const stream = this.native;
    const isDone = (): boolean =>
      this._isBroken || stream.destroyed || (!this._isWaiting && !stream.writableNeedDrain);
    if (isDone()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        stream.off('drain', onDrain);
        stream.off('error', done);
        stream.off('close', done);
        resolve();
      };
      // The writer's own 'drain' listener writes the backlog, which may fill the stream again;
      // it may run after this one, so the check waits until every listener of the event ran.
      const onDrain = (): void => {
        queueMicrotask(() => {
          if (isDone()) {
            done();
          }
        });
      };
      const timeoutMs = this._flushTimeoutOf();
      const timer = timeoutMs > 0 ? setTimeout(done, timeoutMs) : undefined;
      timer?.unref();
      stream.on('drain', onDrain);
      stream.once('error', done);
      stream.once('close', done);
    });
  }

  protected write(line: LogLine, format: LogFormat): void {
    if (this._isBroken) {
      return;
    }
    const text = `${format === 'json' ? this.json(line) : this.text(line)}\n`;
    if (!this._isBuffered) {
      this._send(text);
      return;
    }
    // Lines still in the buffer are written when the process ends, whatever the stream.
    this._armExit();
    this._buffer.push(text);
    this._size += text.length;
    if (this._size >= MAX_BUFFER) {
      this._drain();
    } else {
      this._scheduled ??= setImmediate(() => {
        this._drain();
      });
    }
  }

  private _drain(): void {
    if (this._scheduled !== undefined) {
      clearImmediate(this._scheduled);
      this._scheduled = undefined;
    }
    if (this._buffer.length === 0) {
      return;
    }
    const chunk = this._buffer.join('');
    this._buffer = [];
    this._size = 0;
    if (!this._isBroken) {
      this._send(chunk);
    }
    this._disarmExitWhenIdle();
  }

  /** Listens to the process's 'exit' to write what still waits; once. */
  private _armExit(): void {
    if (!this._isExitArmed) {
      this._isExitArmed = true;
      process.once('exit', this._onExit);
    }
  }

  private _disarmExit(): void {
    if (this._isExitArmed) {
      this._isExitArmed = false;
      process.off('exit', this._onExit);
    }
  }

  /** Stops listening to 'exit' once nothing waits, neither in the buffer nor in the backlog. */
  private _disarmExitWhenIdle(): void {
    if (this._buffer.length === 0 && this._backlog.length === 0) {
      this._disarmExit();
    }
  }

  /**
   * Hands a chunk to the stream. While the stream does not take more, the chunk waits in the
   * backlog until 'drain'; beyond `maxBacklogBytes` it is dropped and counted.
   */
  private _send(chunk: string): void {
    if (this._isWaiting) {
      const bytes = Buffer.byteLength(chunk);
      const limit = this._limit();
      if (this._backlogBytes + bytes > limit) {
        this._drops.add(this._countLines(chunk), bytes, limit);
        return;
      }
      this._armExit();
      this._backlog.push(chunk);
      this._backlogBytes += bytes;
      return;
    }
    if (!this.native.write(chunk) && !this.native.destroyed) {
      this._isWaiting = true;
      this.native.once('drain', this._onDrain);
    }
  }

  /**
   * The longest wait of a flush: the option, the config once loaded, else the default; `0` waits
   * as long as the stream takes, a negative value is the default.
   */
  private _flushTimeoutOf(): number {
    let timeoutMs = this._flushTimeoutMs;
    if (timeoutMs === undefined && config.isLoaded) {
      try {
        timeoutMs = config.get(LogStdoutConfig).flushTimeoutMs;
      } catch {
        timeoutMs = undefined;
      }
    }
    return timeoutMs !== undefined && timeoutMs >= 0 ? timeoutMs : DEFAULT_STDOUT_FLUSH_TIMEOUT_MS;
  }

  /** The backlog's limit: the option, the config or the default; a value below 1 is the default. */
  private _limit(): number {
    let limit = this._maxBacklogBytes;
    if (limit === undefined && config.isLoaded) {
      try {
        limit = config.get(LogStdoutConfig).maxBacklogBytes;
      } catch {
        limit = undefined;
      }
    }
    return limit !== undefined && limit >= 1 ? limit : DEFAULT_STDOUT_MAX_BACKLOG_BYTES;
  }

  /** The number of lines in a chunk: each line ends with a newline. */
  private _countLines(chunk: string): number {
    let count = 0;
    for (let index = chunk.indexOf('\n'); index !== -1; index = chunk.indexOf('\n', index + 1)) {
      count += 1;
    }
    return count;
  }

  /** Stops writing after the stream failed; reports the first error unless it is EPIPE. */
  private _fail(e: unknown): void {
    if (this._isBroken) {
      return;
    }
    this._isBroken = true;
    this._buffer = [];
    this._size = 0;
    this._backlog = [];
    this._backlogBytes = 0;
    this.native.off('drain', this._onDrain);
    this._disarmExit();
    const code = (e as { code?: unknown } | null)?.code;
    if (code !== 'EPIPE' && this.native !== process.stderr) {
      const message = e instanceof Error ? e.message : String(e);
      const stderr = process.stderr;
      // stderr reports a failed write as an 'error' event after the write returned, so the
      // listener stays; a write that throws at once is caught.
      if (!stderr.listeners('error').includes(ignoreStderrError)) {
        stderr.on('error', ignoreStderrError);
      }
      try {
        stderr.write(`[${this.label}] log stream failed, lines are dropped: ${message}\n`);
      } catch {
        // Nothing is left to report on.
      }
    }
  }
}
