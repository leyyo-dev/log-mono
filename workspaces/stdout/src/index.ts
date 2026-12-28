// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads its Symbol.metadata polyfill.
import './leyyo/guard.ts';

export {
  DEFAULT_STDOUT_FLUSH_TIMEOUT_MS,
  DEFAULT_STDOUT_MAX_BACKLOG_BYTES,
  LogStdoutConfig,
} from './config/stdout.config.ts';
// The drops of the writer, kept under the name the package gave them before @leyyo/core held them.
export type { LogDroppedLines as DroppedLines } from '@leyyo/core';
export {
  StdoutWriterProvider,
  StdoutWriterSetup,
  type StdoutOptions,
  type StdoutWriterSetupOptions,
} from './stdout.ts';
