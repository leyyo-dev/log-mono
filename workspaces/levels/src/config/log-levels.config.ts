import { Config, Field, type LogLevel } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Levels per logger name from the environment: `LOG_LEVELS_RULES` by name or FQN prefix
 * (`velo.orders.*=debug;velo.orders.OrderService=trace`). Code wins over the environment,
 * OTA over code. `LOG_LEVELS_CALL` gives levels per call.
 */
@Config(FQN, { prefix: 'LOG_LEVELS' })
export class LogLevelsConfig {
  @Field('Record<leyyo.core.PlainText, leyyo.core.LogLevel>')
  rules: Record<string, LogLevel> = {};

  /**
   * Levels per call, by the call's context fields (log-69): `LOG_LEVELS_CALL`, rules split by
   * `;`, each `field:value[|value][,field:value]=level[@sample][/logger]` (`tenant.id:42=debug@0.1`,
   * `tenant.id:42=debug/velo.orders.*`).
   */
  @Field('leyyo.core.PlainText | undefined')
  call?: string;
}
