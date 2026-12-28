import './leyyo/guard.ts';
import { testResets } from '@leyyo/core';
import { logLevels } from './levels.ts';

export { LogLevelsConfig } from './config/log-levels.config.ts';
export {
  AUDIT_LOGGER,
  logLevels,
  type EndingLevel,
  type LevelMatch,
  type LevelPatch,
  type LevelRule,
  type LevelSource,
  type LogLevels,
  type LogLevelsOta,
  type OtaChange,
  type OtaLevelPatch,
  type PiiKeyPatch,
} from './levels.ts';
export {
  MAX_CALL_RULE_TTL_MS,
  type CallLevelInfo,
  type CallLevelRule,
  type CallRuleSource,
  type RejectedCallRule,
} from './call-rules.ts';

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.log.levels', () => {
  logLevels.$testReset();
});
