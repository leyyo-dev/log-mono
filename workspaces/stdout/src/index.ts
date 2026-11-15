// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads its Symbol.metadata polyfill.
import './guard.ts';

export { DEFAULT_STDOUT_MAX_BACKLOG_BYTES, LogStdoutConfig } from './config/stdout.config.ts';
export type { DroppedLines } from './drop-report.ts';
export {
  StdoutWriterProvider,
  StdoutWriterSetup,
  type StdoutOptions,
  type StdoutWriterSetupOptions,
} from './stdout.ts';
