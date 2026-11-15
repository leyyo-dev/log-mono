/** Lines a writer dropped because its stream did not keep up. */
export interface DroppedLines {
  /** Lines dropped since the writer was created. */
  readonly lines: number;
  /** Their size in bytes (UTF-8). */
  readonly bytes: number;
}

/** How often a writer reports dropped lines on stderr at most. */
const REPORT_INTERVAL_MS = 60_000;

/**
 * Swallows errors of stderr once a writer reports on it: a stderr that fails too must not end the
 * process through an 'error' event without a listener. Added once per process.
 */
const ignoreStderrError = (): void => undefined;

/**
 * Counts the lines a writer drops when its stream does not keep up (a blocked log agent, a slow
 * disk) and reports them on stderr: the first drop at once, later ones at most once a minute, with
 * the count since the last report. stderr is used because the writer's own stream is the one that
 * is full.
 */
export class DropReport {
  private _lines = 0;
  private _bytes = 0;
  private _pendingLines = 0;
  private _pendingBytes = 0;
  private _reportedAt: number | undefined;
  private _timer: NodeJS.Timeout | undefined;

  /** Takes the writer's label for the report; `isSilent` when the writer writes to stderr itself. */
  constructor(
    private readonly _label: string,
    private readonly _isSilent: boolean,
  ) {}

  /** The lines dropped so far. */
  get counts(): DroppedLines {
    return { lines: this._lines, bytes: this._bytes };
  }

  /** Counts a dropped line (or chunk of lines) and reports it when a report is due. */
  add(lines: number, bytes: number, limitBytes: number): void {
    this._lines += lines;
    this._bytes += bytes;
    this._pendingLines += lines;
    this._pendingBytes += bytes;
    const now = Date.now();
    if (this._reportedAt === undefined || now - this._reportedAt >= REPORT_INTERVAL_MS) {
      this._report(limitBytes);
    } else if (this._timer === undefined) {
      // Drops that come after a report are reported once the interval is over, also when no
      // more drops follow.
      this._timer = setTimeout(
        () => {
          this._timer = undefined;
          this._report(limitBytes);
        },
        this._reportedAt + REPORT_INTERVAL_MS - now,
      );
      this._timer.unref();
    }
  }

  private _report(limitBytes: number): void {
    if (this._timer !== undefined) {
      clearTimeout(this._timer);
      this._timer = undefined;
    }
    this._reportedAt = Date.now();
    const lines = this._pendingLines;
    const bytes = this._pendingBytes;
    this._pendingLines = 0;
    this._pendingBytes = 0;
    if (this._isSilent || lines === 0) {
      return;
    }
    const stderr = process.stderr;
    if (!stderr.listeners('error').includes(ignoreStderrError)) {
      stderr.on('error', ignoreStderrError);
    }
    try {
      stderr.write(
        `[${this._label}] log stream too slow, its backlog is full (${String(limitBytes)} bytes): ` +
          `${String(lines)} lines (${String(bytes)} bytes) dropped since the last report, ` +
          `${String(this._lines)} lines (${String(this._bytes)} bytes) in all\n`,
      );
    } catch {
      // Nothing is left to report on.
    }
  }
}
