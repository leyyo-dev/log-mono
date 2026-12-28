import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The default of `LOG_STDOUT_MAX_BACKLOG_BYTES`: 16 MiB. */
export const DEFAULT_STDOUT_MAX_BACKLOG_BYTES = 16 * 1024 * 1024;

/**
 * The default of `LOG_STDOUT_FLUSH_TIMEOUT_MS`: 5 seconds, a ceiling that only stops a flush from
 * waiting forever on a stream that never drains.
 */
export const DEFAULT_STDOUT_FLUSH_TIMEOUT_MS = 5000;

/**
 * Settings of the stdout writer from the environment: `LOG_STDOUT_MAX_BACKLOG_BYTES`, how much the
 * writer keeps while its stream does not take more (16 MiB by default); lines beyond it are dropped,
 * counted and reported on stderr; `LOG_STDOUT_FLUSH_TIMEOUT_MS`, the longest wait of a flush
 * (5 seconds by default). `.stdout({ maxBacklogBytes, flushTimeoutMs })` in code wins over them.
 */
@Config(FQN, { prefix: 'LOG_STDOUT' })
export class LogStdoutConfig {
  @Field('leyyo.core.Integer')
  maxBacklogBytes = DEFAULT_STDOUT_MAX_BACKLOG_BYTES;
  /** The longest wait of `flush()`, in milliseconds; `0` waits as long as the stream takes. */
  @Field('leyyo.core.Integer')
  flushTimeoutMs = DEFAULT_STDOUT_FLUSH_TIMEOUT_MS;
}
