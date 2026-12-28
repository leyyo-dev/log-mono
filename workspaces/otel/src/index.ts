// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads its Symbol.metadata polyfill.
import './leyyo/guard.ts';

export {
  DEFAULT_LOG_OTEL_ENDPOINT,
  DEFAULT_LOG_OTEL_TIMEOUT_MS,
  LogOtelConfig,
} from './config/otel.config.ts';
export {
  OtelWriterProvider,
  OtelWriterSetup,
  type OtelWriterOptions,
  type OtelWriterSetupOptions,
} from './otel.ts';
