import { Config, Field, Secret, TransportInsecureConfig } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The default of `LOG_OTEL_ENDPOINT`: a Collector or agent on this machine (OTLP over HTTP). */
export const DEFAULT_LOG_OTEL_ENDPOINT = 'http://localhost:4318/v1/logs';

/** The default of `LOG_OTEL_TIMEOUT_MS`: 10 seconds, as the OTLP exporters of the specification. */
export const DEFAULT_LOG_OTEL_TIMEOUT_MS = 10_000;

/** The default of `LOG_OTEL_MAX_QUEUE_SIZE`: 2048 lines, as the specification. */
export const DEFAULT_LOG_OTEL_MAX_QUEUE_SIZE = 2048;

/** The default of `LOG_OTEL_BATCH_SIZE`: 512 lines, as the specification. */
export const DEFAULT_LOG_OTEL_BATCH_SIZE = 512;

/** The default of `LOG_OTEL_DELAY_MS`: one second, as the specification. */
export const DEFAULT_LOG_OTEL_DELAY_MS = 1000;

/**
 * Settings of the OpenTelemetry log writer from the environment. They are Leyyo keys
 * (`LOG_OTEL_*`), not the `OTEL_*` keys of the specification, which `@leyyo/app-otel` reads for its
 * traces and metrics: a service sends its log lines over OTLP only when it attaches this writer,
 * and may send them elsewhere than its spans. `.otel({ ... })` in code wins over them.
 */
@Config(FQN, { prefix: 'LOG_OTEL' })
export class LogOtelConfig {
  /** The full URL of the logs (`{collector}/v1/logs`). */
  @Field('leyyo.core.PlainText')
  endpoint = DEFAULT_LOG_OTEL_ENDPOINT;
  /**
   * Headers sent with every export, `key=value` pairs separated by commas, values
   * percent-encoded, e.g. an API key of a vendor.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  headers: string | undefined;
  /** Milliseconds an export may take; it bounds `flush()` too. */
  @Field('leyyo.core.Integer')
  timeoutMs = DEFAULT_LOG_OTEL_TIMEOUT_MS;
  /** Lines that may wait for an export; more are dropped, counted and reported on stderr. */
  @Field('leyyo.core.Integer')
  maxQueueSize = DEFAULT_LOG_OTEL_MAX_QUEUE_SIZE;
  /** The most lines of one export. */
  @Field('leyyo.core.Integer')
  batchSize = DEFAULT_LOG_OTEL_BATCH_SIZE;
  /** Milliseconds a batch that is not full waits for more lines. */
  @Field('leyyo.core.Integer')
  delayMs = DEFAULT_LOG_OTEL_DELAY_MS;
  /**
   * `LOG_OTEL_INSECURE_REASON`: the exception from the transport policy of `@leyyo/core` for a
   * plain `http://` endpoint off loopback, with its reason.
   */
  @Field(TransportInsecureConfig)
  insecure!: TransportInsecureConfig;
}
