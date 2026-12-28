import {
  CommonConfig,
  config,
  ConfigValueError,
  LogWriterProvider,
  LogWriterSetup,
  systemInfo,
  transportPolicy,
  type LineLevel,
  type LogDroppedLines,
  type LogFormat,
  type LogLine,
  type LogRecord,
  type LogWriterSetupOptions,
  type ProviderFactory,
} from '@leyyo/core';
import {
  ROOT_CONTEXT,
  SeverityNumber,
  trace,
  TraceFlags,
  type AnyValue,
  type Attributes,
  type Context,
  type Logger,
} from '@opentelemetry/api';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { resourceFromAttributes, type Resource } from '@opentelemetry/resources';
import {
  BatchLogRecordProcessor,
  LoggerProvider,
  SimpleLogRecordProcessor,
  type LogRecordExporter,
  type LogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import {
  DEFAULT_LOG_OTEL_BATCH_SIZE,
  DEFAULT_LOG_OTEL_DELAY_MS,
  DEFAULT_LOG_OTEL_MAX_QUEUE_SIZE,
  DEFAULT_LOG_OTEL_TIMEOUT_MS,
  LogOtelConfig,
} from './config/otel.config.ts';
import { ExportWatch } from './export-watch.ts';

/** Lines kept while the config is not loaded yet (the writer is attached before it). */
const MAX_PENDING_LINES = 1000;

/** The severity of each level (the OpenTelemetry log data model). */
const SEVERITIES: Readonly<Record<LineLevel, SeverityNumber>> = {
  trace: SeverityNumber.TRACE,
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
  fatal: SeverityNumber.FATAL,
};

/** Where and how the writer exports; every field wins over the config. */
export interface OtelWriterOptions {
  /**
   * The exporter of the lines (a test's `InMemoryLogRecordExporter`); the OTLP exporter of the
   * settings below otherwise.
   */
  readonly exporter?: LogRecordExporter;
  /** Each line as soon as it is written, instead of in batches; for tests. */
  readonly isImmediate?: boolean;
  /** The full URL of the logs; `LOG_OTEL_ENDPOINT`. */
  readonly endpoint?: string;
  /** Headers sent with every export, e.g. an API key of a vendor; `LOG_OTEL_HEADERS`. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Milliseconds an export may take, and the longest wait of `flush()`; `LOG_OTEL_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** Lines that may wait for an export; more are dropped; `LOG_OTEL_MAX_QUEUE_SIZE`. */
  readonly maxQueueSize?: number;
  /** The most lines of one export; `LOG_OTEL_BATCH_SIZE`. */
  readonly batchSize?: number;
  /** Milliseconds a batch that is not full waits for more lines; `LOG_OTEL_DELAY_MS`. */
  readonly delayMs?: number;
}

/** Options an OpenTelemetry writer setup collects. */
export interface OtelWriterSetupOptions extends LogWriterSetupOptions {
  readonly otel?: OtelWriterOptions;
}

/** The setup of `OtelWriterProvider`. */
export class OtelWriterSetup extends LogWriterSetup<OtelWriterProvider, OtelWriterSetupOptions> {
  /** Where and how the lines are exported. */
  otel(options: OtelWriterOptions): this {
    return this.set('otel', options);
  }
}

/**
 * Writes log lines as OpenTelemetry log records over OTLP (app-19), next to the other writers:
 * the level as the severity, the message as the body, the fields, the call attributes and the
 * error (`exception.*`) as attributes, and the trace and span of the call, so the Collector joins a
 * line to its span. Leyyo builds and masks every line; the writer only maps it. Lines of every
 * format are taken. `OtelWriterProvider.create().attach()`.
 * @see OpenTelemetry Specification
 * @see OTLP
 */
export class OtelWriterProvider extends LogWriterProvider<LoggerProvider | undefined> {
  readonly formats: readonly LogFormat[] = ['json', 'text'];
  private _native: LoggerProvider | undefined;
  private readonly _options: OtelWriterOptions;
  private readonly _loggers = new Map<string, Logger>();
  private readonly _pending: LogRecord[] = [];
  private readonly _watch: ExportWatch;
  private _timeoutMs = DEFAULT_LOG_OTEL_TIMEOUT_MS;

  /** The setup of an OpenTelemetry writer: `.otel(...)`, `.writer(...)`, `.attach()`. */
  static create(name?: string): OtelWriterSetup {
    const factory: ProviderFactory<OtelWriterProvider, OtelWriterSetupOptions> = (o, n) =>
      new OtelWriterProvider(n, o);
    return new OtelWriterSetup(name, factory);
  }

  /** Takes the Leyyo options of a log writer and where the lines go. */
  protected constructor(name: string | undefined, options: Readonly<OtelWriterSetupOptions>) {
    super('otel', name, options.writer);
    this._options = options.otel ?? {};
    this._watch = new ExportWatch(this.label);
  }

  /** The logger provider of OpenTelemetry, once the writer started exporting. */
  get native(): LoggerProvider | undefined {
    return this._native;
  }

  /**
   * The lines that were not exported: a full queue (1000 lines while the config is not loaded,
   * `maxQueueSize` afterwards) or an export that failed. `bytes` is 0: sizes are not measured.
   */
  get dropped(): LogDroppedLines {
    return this._watch.counts;
  }

  /**
   * Exports what the writer holds, within the time limit of an export, and reports the lines lost
   * since the last report: nobody else would when the process ends.
   */
  override async flush(): Promise<void> {
    // Before it too: the logger may give up on a flush that takes long.
    this._watch.tell();
    try {
      await this._native?.forceFlush({ timeoutMillis: this._timeoutMs });
    } finally {
      this._watch.tell();
    }
  }

  /**
   * Exports what the writer holds and lets the exporter go; only for a writer of a test, as the
   * logger keeps its writers for the life of the process.
   */
  async $testClose(): Promise<void> {
    await this._native?.shutdown();
    this._native = undefined;
    this._loggers.clear();
  }

  protected write(line: LogLine): void {
    if (this._native === undefined) {
      if (this._options.exporter === undefined && !config.isLoaded) {
        if (this._pending.length >= MAX_PENDING_LINES) {
          this._watch.add(
            1,
            `the config is not loaded and ${String(MAX_PENDING_LINES)} lines wait`,
          );
          return;
        }
        this._pending.push(line.record);
        return;
      }
      this._native = this._start();
      for (const record of this._pending.splice(0)) {
        this._emit(record);
      }
    }
    this._emit(line.record);
  }

  /**
   * Builds the logger provider with the exporter of the options, else the OTLP exporter of the
   * settings.
   * @throws {DeveloperError} `leyyo.core.transport.refused` for a plain `http://` endpoint off
   * loopback without `LOG_OTEL_INSECURE_REASON`; {ConfigValueError} for headers that are not
   * percent-encoded.
   */
  private _start(): LoggerProvider {
    const settings = config.isLoaded ? config.get(LogOtelConfig) : undefined;
    this._timeoutMs = this._options.timeoutMs ?? settings?.timeoutMs ?? DEFAULT_LOG_OTEL_TIMEOUT_MS;
    const exporter = this._watch.exporterOf(this._options.exporter ?? this._exporterOf(settings));
    return new LoggerProvider({
      resource: this._resource(),
      processors: [
        this._options.isImmediate === true
          ? new SimpleLogRecordProcessor({ exporter })
          : this._batchesOf(exporter, settings),
      ],
    });
  }

  /** The batch processor of the options and the settings, its losses counted. */
  private _batchesOf(
    exporter: LogRecordExporter,
    settings: LogOtelConfig | undefined,
  ): LogRecordProcessor {
    const o = this._options;
    // At least 1: OpenTelemetry would never end a flush with empty batches.
    const maxQueueSize = Math.max(
      1,
      o.maxQueueSize ?? settings?.maxQueueSize ?? DEFAULT_LOG_OTEL_MAX_QUEUE_SIZE,
    );
    const batchSize = o.batchSize ?? settings?.batchSize ?? DEFAULT_LOG_OTEL_BATCH_SIZE;
    return this._watch.processorOf(
      new BatchLogRecordProcessor({
        exporter,
        exportTimeoutMillis: this._timeoutMs,
        maxQueueSize,
        maxExportBatchSize: Math.min(Math.max(1, batchSize), maxQueueSize),
        scheduledDelayMillis: o.delayMs ?? settings?.delayMs ?? DEFAULT_LOG_OTEL_DELAY_MS,
      }),
      maxQueueSize,
    );
  }

  /** The OTLP exporter of the options and the settings, after the transport policy. */
  private _exporterOf(settings: LogOtelConfig | undefined): LogRecordExporter {
    const url = this._options.endpoint ?? settings?.endpoint ?? 'http://localhost:4318/v1/logs';
    const headers = this._options.headers ?? this._headersOf(settings?.headers);
    transportPolicy.check({
      kind: 'otlp',
      name: 'logs',
      address: url,
      tls: /^https:/i.test(url) ? 'verified' : 'none',
      hasCredentials: Object.keys(headers).length > 0,
      insecure: settings?.insecure,
      setting: 'LOG_OTEL_ENDPOINT, or LOG_OTEL_INSECURE_REASON',
    });
    return new OTLPLogExporter({ url, headers: { ...headers }, timeoutMillis: this._timeoutMs });
  }

  /** The resource of the service, as `@leyyo/app-otel` gives its spans. */
  private _resource(): Resource {
    const name = systemInfo.serviceName ?? systemInfo.name ?? 'unknown-service';
    const deployEnv = config.isLoaded ? config.get(CommonConfig).deployEnv : undefined;
    return resourceFromAttributes({
      'service.name': name,
      ...(systemInfo.version === undefined ? {} : { 'service.version': systemInfo.version }),
      'service.instance.id':
        systemInfo.pid === undefined
          ? systemInfo.instance
          : `${systemInfo.instance}-${String(systemInfo.pid)}`,
      ...(deployEnv === undefined ? {} : { 'deployment.environment.name': deployEnv }),
      ...(systemInfo.hostname === undefined ? {} : { 'host.name': systemInfo.hostname }),
    });
  }

  /** Emits one record through the logger of its name (the instrumentation scope). */
  private _emit(record: LogRecord): void {
    const name = record.logger ?? 'leyyo';
    let otelLogger = this._loggers.get(name);
    if (otelLogger === undefined) {
      otelLogger = this._native?.getLogger(name);
      if (otelLogger === undefined) {
        return;
      }
      this._loggers.set(name, otelLogger);
    }
    const context = this._contextOf(record);
    otelLogger.emit({
      timestamp: record.time,
      severityNumber: SEVERITIES[record.level],
      severityText: record.level.toUpperCase(),
      body: record.message,
      attributes: this._attributesOf(record),
      ...(context === undefined ? {} : { context }),
    });
  }

  /** The fields, the call attributes, the error and the context ids as attributes. */
  private _attributesOf(record: LogRecord): Attributes {
    const attributes: Record<string, AnyValue> = {};
    for (const [key, value] of Object.entries(record.fields ?? {})) {
      attributes[key] = this._valueOf(value);
    }
    for (const [key, value] of Object.entries(record.attributes ?? {})) {
      attributes[key] = this._valueOf(value);
    }
    const { error, context } = record;
    if (error !== undefined) {
      attributes['exception.type'] = error.name;
      attributes['exception.message'] = error.message;
      if (error.stack !== undefined) {
        attributes['exception.stacktrace'] = error.stack;
      }
      if (error.code !== undefined) {
        attributes['leyyo.error.code'] = error.code;
      }
      if (error.params !== undefined) {
        attributes['leyyo.error.params'] = this._valueOf(error.params);
      }
      // The call the error was created in, when the line is of another one.
      const { origin } = error;
      if (origin?.kind !== undefined) {
        attributes['leyyo.error.origin.kind'] = origin.kind;
      }
      if (origin?.contextId !== undefined) {
        attributes['leyyo.error.origin.context_id'] = String(origin.contextId);
      }
      if (origin?.correlationId !== undefined) {
        attributes['leyyo.error.origin.correlation_id'] = origin.correlationId;
      }
      if (origin?.traceId !== undefined) {
        attributes['leyyo.error.origin.trace_id'] = origin.traceId;
      }
    }
    if (context?.correlationId !== undefined) {
      attributes['leyyo.correlation_id'] = context.correlationId;
    }
    if (context?.kind !== undefined) {
      attributes['leyyo.context.kind'] = context.kind;
    }
    if (record.durationMs !== undefined) {
      attributes['leyyo.duration_ms'] = record.durationMs;
    }
    if (record.tags !== undefined && record.tags.length > 0) {
      attributes['leyyo.tags'] = [...record.tags];
    }
    return attributes;
  }

  /** The context of the span of the call, so the line joins it; none outside a traced call. */
  private _contextOf(record: LogRecord): Context | undefined {
    const traceId = record.context?.traceId;
    const spanId = record.context?.spanId;
    if (traceId === undefined || spanId === undefined) {
      return undefined;
    }
    const spanContext = { traceId, spanId, traceFlags: TraceFlags.SAMPLED };
    return trace.isSpanContextValid(spanContext)
      ? trace.setSpanContext(ROOT_CONTEXT, spanContext)
      : undefined;
  }

  /** A masked value as OpenTelemetry takes it: JSON values, dates as ISO text. */
  private _valueOf(value: unknown): AnyValue {
    if (value === null || value === undefined) {
      return null;
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'bigint') {
      return value.toString();
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
    if (Array.isArray(value)) {
      return value.map((v: unknown) => this._valueOf(v));
    }
    if (typeof value === 'object') {
      const map: Record<string, AnyValue> = {};
      for (const [key, inner] of Object.entries(value)) {
        map[key] = this._valueOf(inner);
      }
      return map;
    }
    // A symbol or a function; the logger leaves neither in a masked line.
    return typeof value === 'symbol' ? value.toString() : null;
  }

  /**
   * The headers of `LOG_OTEL_HEADERS`: `key=value` pairs, values percent-encoded.
   * @throws {ConfigValueError} when a value is not valid percent-encoding; the error names the
   * header, never the value.
   */
  private _headersOf(text: string | undefined): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const pair of (text ?? '').split(',')) {
      const at = pair.indexOf('=');
      if (at <= 0) {
        continue;
      }
      const header = pair.slice(0, at).trim();
      try {
        headers[header] = decodeURIComponent(pair.slice(at + 1).trim());
      } catch {
        // The native error is dropped on purpose: nothing of the value may reach the logs.
        throw new ConfigValueError({
          key: 'LOG_OTEL_HEADERS',
          header,
          problem: 'a header value is not valid percent-encoding',
          hint: 'The values of LOG_OTEL_HEADERS are percent-encoded, as OTEL_EXPORTER_OTLP_HEADERS of the OpenTelemetry spec.',
          fix: `Percent-encode the value of the ${header} header in LOG_OTEL_HEADERS (% as %25, a space as %20).`,
        });
      }
    }
    return headers;
  }
}
