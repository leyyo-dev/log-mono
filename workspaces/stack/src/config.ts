import { Config, Field } from '@leyyo/core';

/**
 * Stack shortening from the environment: `LOG_STACK_SHORTCUTS="m=mercedes"` (letter → npm scope
 * without `@`), `LOG_STACK_PREFIXES` (more project paths written as `~/`), `LOG_STACK_COMPACT`
 * (`node_modules/` as `$/`) and `LOG_STACK_STRIP_DIRS` (folders dropped at the start of paths).
 * Code wins over them.
 */
@Config('leyyo.log.LogStackConfig', { prefix: 'LOG_STACK' })
export class LogStackConfig {
  @Field('Record<text, text>') shortcuts: Record<string, string> = {};
  @Field('List<text>') prefixes: string[] = [];
  @Field('boolean') compact = true;
  @Field('List<text> | undefined') stripDirs: string[] | undefined;
}
