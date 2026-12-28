import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Stack shortening from the environment: `LOG_STACK_SHORTCUTS="m=mercedes"` (letter → npm scope
 * without `@`), `LOG_STACK_PREFIXES` (more project paths written as `~/`), `LOG_STACK_COMPACT`
 * (`node_modules/` as `$/`) and `LOG_STACK_STRIP_DIRS` (folders dropped at the start of paths).
 * Code wins over them.
 */
@Config(FQN, { prefix: 'LOG_STACK' })
export class LogStackConfig {
  @Field('Record<leyyo.core.PlainText, leyyo.core.PlainText>')
  shortcuts: Record<string, string> = {};
  @Field('List<leyyo.core.PlainText>')
  prefixes: string[] = [];
  @Field('boolean')
  compact = true;
  @Field('List<leyyo.core.PlainText> | undefined')
  stripDirs: string[] | undefined;
}
