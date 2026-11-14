import type { Writable } from 'node:stream';
import {
  LogWriterProvider,
  LogWriterSetup,
  type LogFormat,
  type LogLine,
  type LogWriterSetupOptions,
  type ProviderFactory,
} from '@leyyo/core';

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

/** How long `flush()` waits for the stream to drain before it gives up. */
const FLUSH_TIMEOUT_MS = 5000;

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
  /** Writes what is still buffered when the process ends; on `exit` only while lines wait. */
  private readonly _onExit = (): void => {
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
    // A broken pipe (`node app | head`) or a full disk must not crash the process: the writer
    // stops writing; only errors other than EPIPE are reported, once, on stderr.
    this.native.on('error', (e: unknown) => {
      this._fail(e);
    });
  }

  /**
   * Writes the buffered lines and waits until the stream took them: until it drains, fails or
   * closes, at most 5 seconds.
   */
  override flush(): Promise<void> {
    this._drain();
    const stream = this.native;
    if (this._isBroken || !stream.writableNeedDrain || stream.destroyed) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        stream.off('drain', done);
        stream.off('error', done);
        stream.off('close', done);
        resolve();
      };
      const timer = setTimeout(done, FLUSH_TIMEOUT_MS);
      timer.unref();
      stream.once('drain', done);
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
      this.native.write(text);
      return;
    }
    if (this._buffer.length === 0) {
      // Lines still in the buffer are written when the process ends, whatever the stream.
      process.once('exit', this._onExit);
    }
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
    process.off('exit', this._onExit);
    const chunk = this._buffer.join('');
    this._buffer = [];
    this._size = 0;
    if (!this._isBroken) {
      this.native.write(chunk);
    }
  }

  /** Stops writing after the stream failed; reports the first error unless it is EPIPE. */
  private _fail(e: unknown): void {
    if (this._isBroken) {
      return;
    }
    this._isBroken = true;
    this._buffer = [];
    this._size = 0;
    process.off('exit', this._onExit);
    const code = (e as { code?: unknown } | null)?.code;
    if (code !== 'EPIPE' && this.native !== process.stderr) {
      const message = e instanceof Error ? e.message : String(e);
      process.stderr.write(`[${this.label}] log stream failed, lines are dropped: ${message}\n`);
    }
  }
}
