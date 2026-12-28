// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads its Symbol.metadata polyfill.
import './leyyo/guard.ts';

export {
  ConsoleWriterProvider,
  ConsoleWriterSetup,
  type ConsoleOptions,
  type ConsoleTarget,
  type ConsoleWriterSetupOptions,
} from './console.ts';
