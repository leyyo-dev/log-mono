import './guard.ts';
import { testResets } from '@leyyo/core';
import { logLevels } from './levels.ts';

export { LogLevelsConfig } from './config/log-levels.config.ts';
export {
  AUDIT_LOGGER,
  logLevels,
  type LevelMatch,
  type LevelPatch,
  type LevelRule,
  type LevelSource,
  type LogLevels,
  type LogLevelsOta,
  type OtaChange,
  type PiiKeyPatch,
} from './levels.ts';

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.log.levels', () => {
  logLevels.$testReset();
});
