import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The default of `LOG_PINO_MAX_BUFFER_BYTES`: 16 MiB. */
export const DEFAULT_PINO_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * The default of `LOG_PINO_FLUSH_TIMEOUT_MS`: 10 seconds, a ceiling that only stops a flush from
 * waiting forever on a stuck transport.
 */
export const DEFAULT_PINO_FLUSH_TIMEOUT_MS = 10_000;

/**
 * Settings of the pino writer from the environment: `LOG_PINO_MAX_BUFFER_BYTES`, how much the writer
 * lets wait in memory while its destination or transport does not keep up (16 MiB by default);
 * lines beyond it are dropped, counted and reported on stderr; `LOG_PINO_FLUSH_TIMEOUT_MS`, the
 * longest wait of a flush (10 seconds by default). `.pino({ maxBufferBytes, flushTimeoutMs })` in
 * code wins over them.
 */
@Config(FQN, { prefix: 'LOG_PINO' })
export class LogPinoConfig {
  @Field('leyyo.core.Integer')
  maxBufferBytes = DEFAULT_PINO_MAX_BUFFER_BYTES;
  /** The longest wait of `flush()`, in milliseconds; `0` waits as long as the stream takes. */
  @Field('leyyo.core.Integer')
  flushTimeoutMs = DEFAULT_PINO_FLUSH_TIMEOUT_MS;
}
