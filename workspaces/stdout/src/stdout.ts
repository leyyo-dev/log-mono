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
    if (this._isBuffered && stream === undefined) {
      // Lines still in the buffer are written when the process ends.
      process.once('exit', () => {
        this._drain();
      });
    }
  }

  /** Writes the buffered lines and waits until the stream took them. */
  override flush(): Promise<void> {
    this._drain();
    if (!this.native.writableNeedDrain) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.native.once('drain', () => {
        resolve();
      });
    });
  }

  protected write(line: LogLine, format: LogFormat): void {
    const text = `${format === 'json' ? this.json(line) : this.text(line)}\n`;
    if (!this._isBuffered) {
      this.native.write(text);
      return;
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
    const chunk = this._buffer.join('');
    this._buffer = [];
    this._size = 0;
    this.native.write(chunk);
  }
}
