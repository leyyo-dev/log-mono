import {
  LogWriterProvider,
  LogWriterSetup,
  type LineLevel,
  type LogFormat,
  type LogLine,
  type LogWriterSetupOptions,
  type ProviderFactory,
} from '@leyyo/core';

/** A method of a console: it takes the line. */
type ConsoleMethod = (line: unknown) => void;

/**
 * What the writer needs of a console: `log`, and the methods of the levels where it has them. The
 * global `console` of every runtime fits.
 */
export interface ConsoleTarget {
  readonly log: ConsoleMethod;
  readonly error?: ConsoleMethod;
  readonly warn?: ConsoleMethod;
  readonly info?: ConsoleMethod;
  readonly debug?: ConsoleMethod;
}

/** Options of `.console(...)`. */
export interface ConsoleOptions {
  /** Where lines go; the global `console` by default. */
  readonly target?: ConsoleTarget;
  /**
   * Lines go to the method of their level, so the platform shows their severity: `fatal` and
   * `error` to `error`, `warn` to `warn`, `info` to `info`, `debug` and `trace` to `debug`
   * (never `console.trace`, which prints a stack); a method the target lacks is `log`. True by
   * default; with false every line goes to `log`.
   */
  readonly shouldSplitLevels?: boolean;
  /**
   * JSON lines are handed over as the object instead of its text, for platforms that index the
   * fields of a logged object (Cloudflare Workers Logs, a browser's console). False by default:
   * one line of JSON text, which every collector reads.
   */
  readonly shouldPassObjects?: boolean;
}

/** Options a console writer setup collects. */
export interface ConsoleWriterSetupOptions extends LogWriterSetupOptions {
  readonly console?: ConsoleOptions;
}

/** The setup of `ConsoleWriterProvider`. */
export class ConsoleWriterSetup extends LogWriterSetup<
  ConsoleWriterProvider,
  ConsoleWriterSetupOptions
> {
  /** The target and how lines are handed to it. */
  console(options: ConsoleOptions): this {
    return this.set('console', options);
  }
}

/** The method of each level; `trace` is `debug`, since `console.trace` prints a stack. */
const METHOD_OF: Readonly<Record<LineLevel, keyof ConsoleTarget>> = {
  fatal: 'error',
  error: 'error',
  warn: 'warn',
  info: 'info',
  debug: 'debug',
  trace: 'debug',
};

/**
 * Writes one line per record, JSON or text, to the console: for runtimes without `process.stdout`
 * (Cloudflare Workers, Deno Deploy, Vercel Edge, a browser), whose platform collects the console:
 * `ConsoleWriterProvider.create().attach()`. It uses nothing of Node.js and keeps no buffer: a
 * line is handed over as it is logged, so nothing waits when the runtime stops the isolate.
 */
export class ConsoleWriterProvider extends LogWriterProvider<ConsoleTarget> {
  readonly formats: readonly LogFormat[] = ['json', 'text'];
  readonly native: ConsoleTarget;
  private readonly _shouldSplitLevels: boolean;
  private readonly _shouldPassObjects: boolean;

  /** The setup of a console writer: `.console(...)`, `.writer(...)`, `.attach()`. */
  static create(name?: string): ConsoleWriterSetup {
    const factory: ProviderFactory<ConsoleWriterProvider, ConsoleWriterSetupOptions> = (o, n) =>
      new ConsoleWriterProvider(n, o);
    return new ConsoleWriterSetup(name, factory);
  }

  /** Writes to the given target, or to the global `console`. */
  protected constructor(name: string | undefined, options: Readonly<ConsoleWriterSetupOptions>) {
    super('console', name, options.writer);
    this.native = options.console?.target ?? globalThis.console;
    this._shouldSplitLevels = options.console?.shouldSplitLevels ?? true;
    this._shouldPassObjects = options.console?.shouldPassObjects ?? false;
  }

  protected write(line: LogLine, format: LogFormat): void {
    const target = this.native;
    const own = this._shouldSplitLevels ? target[METHOD_OF[line.record.level]] : undefined;
    const method = own ?? target.log;
    if (format === 'text') {
      method.call(target, this.text(line));
    } else if (this._shouldPassObjects) {
      method.call(target, line.json());
    } else {
      method.call(target, this.json(line));
    }
  }
}
