import { Config, Field, type LogLevel } from '@leyyo/core';

/**
 * Levels per logger name from the environment: `LOG_LEVELS_RULES` by name or FQN prefix
 * (`com.acme.orders.*=debug;com.acme.orders.OrderService=trace`), and
 * `LOG_LEVELS_SHOULD_FETCH_ON_START`. Code wins over the environment, OTA over code.
 */
@Config('leyyo.log.LogLevelsConfig', { prefix: 'LOG_LEVELS' })
export class LogLevelsConfig {
  @Field('Record<text, leyyo.core.LogLevel>') rules: Record<string, LogLevel> = {};
  /**
   * With a hub attached, take the levels set from the central application when the pod starts,
   * so a pod set to `debug` stays there after a restart.
   */
  @Field('boolean') shouldFetchOnStart = true;
}
