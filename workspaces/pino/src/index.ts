// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads its Symbol.metadata polyfill.
import './leyyo/guard.ts';

export {
  DEFAULT_PINO_FLUSH_TIMEOUT_MS,
  DEFAULT_PINO_MAX_BUFFER_BYTES,
  LogPinoConfig,
} from './config/pino.config.ts';
// The drops of the writer, kept under the name the package gave them before @leyyo/core held them.
export type { LogDroppedLines as DroppedLines } from '@leyyo/core';
export {
  PinoWriterProvider,
  PinoWriterSetup,
  type PinoTransportOptions,
  type PinoWriterOptions,
  type PinoWriterSetupOptions,
} from './pino.ts';
// pino is installed by this package only; applications import it from here (one copy).
export {
  pino,
  type DestinationStream,
  type Logger as PinoLogger,
  type LoggerOptions as PinoLoggerOptions,
} from 'pino';
