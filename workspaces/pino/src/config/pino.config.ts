import { Config, Field } from '@leyyo/core';

/** The default of `LOG_PINO_MAX_BUFFER_BYTES`: 16 MiB. */
export const DEFAULT_PINO_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * Settings of the pino writer from the environment: `LOG_PINO_MAX_BUFFER_BYTES`, how much the writer
 * lets wait in memory while its destination or transport does not keep up (16 MiB by default);
 * lines beyond it are dropped, counted and reported on stderr. `.pino({ maxBufferBytes })` in code
 * wins over it.
 */
@Config('leyyo.log.LogPinoConfig', { prefix: 'LOG_PINO' })
export class LogPinoConfig {
  @Field('integer') maxBufferBytes = DEFAULT_PINO_MAX_BUFFER_BYTES;
}
