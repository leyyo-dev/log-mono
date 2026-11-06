// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads its Symbol.metadata polyfill.
import './guard.ts';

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
