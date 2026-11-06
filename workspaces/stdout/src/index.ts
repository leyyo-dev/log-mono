// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads its Symbol.metadata polyfill.
import './guard.ts';

export {
  StdoutWriterProvider,
  StdoutWriterSetup,
  type StdoutOptions,
  type StdoutWriterSetupOptions,
} from './stdout.ts';
