import { Config, Field, type LogLevel } from '@leyyo/core';

/**
 * Levels per logger name from the environment: `LOG_LEVELS_RULES` by name or FQN prefix
 * (`velo.orders.*=debug;velo.orders.OrderService=trace`). Code wins over the environment,
 * OTA over code. `LOG_LEVELS_CALL` gives levels per call.
 */
@Config('leyyo.log.LogLevelsConfig', { prefix: 'LOG_LEVELS' })
export class LogLevelsConfig {
  @Field('Record<leyyo.core.PlainText, leyyo.core.LogLevel>')
  rules: Record<string, LogLevel> = {};

  /**
   * Levels per call, by the call's context fields (log-69): `LOG_LEVELS_CALL`, rules split by
   * `;`, each `field:value[|value][,field:value]=level[@sample]` (`tenant.id:42=debug@0.1`).
   */
  @Field('leyyo.core.PlainText | undefined')
  call?: string;
}
