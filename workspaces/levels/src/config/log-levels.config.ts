import { Config, Field, type LogLevel } from '@leyyo/core';

/**
 * Levels per logger name from the environment: `LOG_LEVELS_RULES` by name or FQN prefix
 * (`com.acme.orders.*=debug;com.acme.orders.OrderService=trace`). Code wins over the environment,
 * OTA over code.
 */
@Config('leyyo.log.LogLevelsConfig', { prefix: 'LOG_LEVELS' })
export class LogLevelsConfig {
  @Field('Record<leyyo.core.PlainText, leyyo.core.LogLevel>') rules: Record<string, LogLevel> = {};
}
