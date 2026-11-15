import { Config, Field } from '@leyyo/core';

/** The default of `LOG_STDOUT_MAX_BACKLOG_BYTES`: 16 MiB. */
export const DEFAULT_STDOUT_MAX_BACKLOG_BYTES = 16 * 1024 * 1024;

/**
 * Settings of the stdout writer from the environment: `LOG_STDOUT_MAX_BACKLOG_BYTES`, how much the
 * writer keeps while its stream does not take more (16 MiB by default); lines beyond it are dropped,
 * counted and reported on stderr. `.stdout({ maxBacklogBytes })` in code wins over it.
 */
@Config('leyyo.log.LogStdoutConfig', { prefix: 'LOG_STDOUT' })
export class LogStdoutConfig {
  @Field('integer') maxBacklogBytes = DEFAULT_STDOUT_MAX_BACKLOG_BYTES;
}
