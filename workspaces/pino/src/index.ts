// @leyyo/core first: it loads its Symbol.metadata polyfill.
import '@leyyo/core';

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
