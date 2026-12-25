import { backgroundWork, type LogDroppedLines, type StopWork } from '@leyyo/core';
import type { LogRecordExporter, LogRecordProcessor } from '@opentelemetry/sdk-logs';

/** The shortest time between two reports of lost lines on stderr. */
const REPORT_INTERVAL_MS = 60_000;

/** `ExportResultCode.SUCCESS` of `@opentelemetry/core`, which is no dependency of this package. */
const EXPORT_SUCCESS = 0;

/** The error listener of stderr: a closed stderr never ends the process. */
const ignoreStderrError = (): void => undefined;

/**
 * Counts the lines that never reach the Collector: the batch processor of OpenTelemetry drops what
 * its full queue does not take, and what an export failed with, without a word. The first loss is
 * reported on stderr at once, later ones at most once a minute.
 */
export class ExportWatch {
  private readonly _label: string;
  private _lines = 0;
  private _pendingLines = 0;
  private _waiting = 0;
  private _reason = '';
  private _reportedAt: number | undefined;
  private _cancel: StopWork | undefined;

  constructor(label: string) {
    this._label = label;
  }

  /** The lines lost so far; their size is not known (`bytes` is 0). */
  get counts(): LogDroppedLines {
    return { lines: this._lines, bytes: 0 };
  }

  /** Counts lost lines and reports them when a report is due. */
  add(lines: number, reason: string): void {
    this._lines += lines;
    this._pendingLines += lines;
    this._reason = reason;
    const waitMs =
      this._reportedAt === undefined ? 0 : this._reportedAt + REPORT_INTERVAL_MS - Date.now();
    if (waitMs <= 0) {
      this._report();
    } else {
      this._cancel ??= backgroundWork.retryLater('leyyo.log.ExportWatch.report', waitMs, () => {
        this._report();
      });
    }
  }

  /** Reports the losses not reported yet, without waiting for the minute; nothing when there are none. */
  tell(): void {
    if (this._pendingLines > 0) {
      this._report();
    }
  }

  /** `exporter`, with the lines of its failed exports counted. */
  exporterOf(exporter: LogRecordExporter): LogRecordExporter {
    return {
      export: (records, answer) => {
        this._waiting -= records.length;
        exporter.export(records, (result) => {
          const code: number = result.code;
          if (code !== EXPORT_SUCCESS) {
            const { error } = result;
            this.add(
              records.length,
              `the export failed${error === undefined ? '' : ` (${error.name}: ${error.message})`}`,
            );
          }
          answer(result);
        });
      },
      forceFlush: () => exporter.forceFlush(),
      shutdown: () => exporter.shutdown(),
    };
  }

  /**
   * `processor`, given no more lines than wait for the exporter up to `maxQueueSize`; the others are
   * counted. The queue of the processor has the same size, so it never drops a line by itself.
   */
  processorOf(processor: LogRecordProcessor, maxQueueSize: number): LogRecordProcessor {
    return {
      onEmit: (record, context) => {
        if (this._waiting >= maxQueueSize) {
          this.add(1, `the queue of ${String(maxQueueSize)} lines is full`);
          return;
        }
        this._waiting++;
        processor.onEmit(record, context);
      },
      forceFlush: (options) => processor.forceFlush(options),
      shutdown: () => processor.shutdown(),
    };
  }

  private _report(): void {
    this._cancel?.();
    this._cancel = undefined;
    this._reportedAt = Date.now();
    const lines = this._pendingLines;
    this._pendingLines = 0;
    const { stderr } = process;
    if (!stderr.listeners('error').includes(ignoreStderrError)) {
      stderr.on('error', ignoreStderrError);
    }
    try {
      stderr.write(
        `[${this._label}] ${String(lines)} lines dropped since the last report, ${String(this._lines)} in all; the last because ${this._reason}\n`,
      );
    } catch {
      // stderr is gone: the count stays in `dropped`.
    }
  }
}
