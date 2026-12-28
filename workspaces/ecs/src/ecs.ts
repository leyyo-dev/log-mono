import {
  callAttributes,
  CommonConfig,
  config,
  LogSchemaProvider,
  LogSchemaSetup,
  systemInfo,
  type LogRecord,
  type LogSchemaOptions,
  type LogSchemaSetupOptions,
  type ProviderFactory,
} from '@leyyo/core';

/** Elasticsearch field types of the log schema. */
export type EcsFieldType = 'date' | 'keyword' | 'long' | 'text' | 'match_only_text' | 'boolean';

/**
 * Every field an ECS line can hold, with its Elasticsearch type: the single source of the index
 * template. Renaming a field or changing its type is a breaking change.
 */
export const ECS_FIELDS = {
  '@timestamp': 'date',
  'log.level': 'keyword',
  'log.logger': 'keyword',
  message: 'match_only_text',
  'ecs.version': 'keyword',
  tags: 'keyword',
  'service.name': 'keyword',
  'service.version': 'keyword',
  'service.environment': 'keyword',
  'cloud.region': 'keyword',
  'host.hostname': 'keyword',
  'process.pid': 'long',
  // The context id, unique within the process, like a thread id.
  'process.thread.id': 'long',
  'event.duration': 'long',
  'event.category': 'keyword',
  'error.type': 'keyword',
  'error.code': 'keyword',
  'error.message': 'match_only_text',
  'error.stack_trace': 'text',
  // The active span of OpenTelemetry (`tracing` of the core), to join logs and traces.
  'trace.id': 'keyword',
  'span.id': 'keyword',
  // Context values `mapContext` puts on ECS fields. The call fields (`http.route`, `url.path`...)
  // come from `callAttributes` of the core, typed in `buildTemplate`.
  'user.id': 'keyword',
  'organization.id': 'keyword',
  // Call fields of drivers the process that builds the template may not load (log-68), typed as
  // their rules type them, so the template is the same with or without the driver: the Kafka
  // listener of `@leyyo/broker-kafka` (`kafkaCall`).
  'messaging.destination.partition.id': 'long',
  'messaging.kafka.offset': 'keyword',
  // Fields without an ECS equivalent; `ctx` is never mapped dynamically.
  'ctx.kind': 'keyword',
  'ctx.correlationId': 'keyword',
  'ctx.contextId': 'keyword',
  'ctx.contextPath': 'keyword',
  'ctx.errorGroup': 'keyword',
  // The line of the application's code a developer error points at.
  'ctx.errorWhere': 'keyword',
  'ctx.alreadyLogged': 'boolean',
  // The call the error was created in, when the line is of another one (`error.origin`).
  'ctx.errorOrigin.kind': 'keyword',
  'ctx.errorOrigin.contextId': 'keyword',
  'ctx.errorOrigin.correlationId': 'keyword',
  'ctx.errorOrigin.traceId': 'keyword',
  'ctx.errorOrigin.spanId': 'keyword',
  'ctx.truncated': 'boolean',
  // JSON texts: searchable, never exploding the mapping.
  'ctx.fields': 'text',
  'ctx.params': 'text',
  'ctx.custom': 'text',
  'ctx.causes': 'text',
  // The errors of a MultipleError, each with its name, message and params.
  'ctx.errorItems': 'text',
  'ctx.problems': 'text',
} as const satisfies Record<string, EcsFieldType>;

/** Context values that have an ECS field of their own. */
export type EcsContextField = 'user.id' | 'organization.id' | 'url.path' | 'http.request.method';

/** Targets of `EcsSchemaProvider.mapContext`. */
export interface EcsTarget {
  /** An ECS field: `to.field('user.id', read(ctx.tokens.userId))`. */
  field(name: EcsContextField, value: unknown): void;
  /** A keyword under `labels`, filterable in Kibana: `to.label('tenant', ...)`. */
  label(name: string, value: unknown): void;
  /** Into `ctx.custom`, a JSON text: searchable, never mapped. */
  extra(name: string, value: unknown): void;
}

/** The ECS category of an error group. */
const CATEGORIES: Readonly<Record<string, string>> = {
  security: 'authentication',
  connection: 'network',
  developer: 'configuration',
};

/** The mapping of one field or object in the index template. */
export interface EcsMapping {
  readonly type?: EcsFieldType;
  readonly dynamic?: boolean;
  readonly properties?: Record<string, EcsMapping>;
}

/** A dynamic template of Elasticsearch: the mapping of the fields whose path matches. */
export interface EcsDynamicTemplate {
  readonly path_match: string;
  readonly match_mapping_type: string;
  readonly mapping: EcsMapping;
}

/** An Elasticsearch component template. */
export interface EcsComponentTemplate {
  readonly template: {
    readonly mappings: {
      /** Rules for fields named at runtime: every label is a keyword. */
      readonly dynamic_templates: readonly Record<string, EcsDynamicTemplate>[];
      readonly properties: Record<string, EcsMapping>;
    };
  };
  readonly _meta: { readonly description: string };
}

/**
 * Lines in Elastic Common Schema, for Elasticsearch and Kibana: ECS names, the service from the
 * package and `CommonConfig`, the error group as `event.category`, JSON texts for what has no
 * fixed field. `EcsSchemaProvider.create().schema({ context: (read, to) => ... }).attach()`; the
 * `context` mapping says which context values become ECS fields, labels or extra values.
 * @see Elastic Common Schema 8.11
 */
export class EcsSchemaProvider extends LogSchemaProvider<EcsTarget> {
  /** The environment found for the config section it was read from. */
  private _environmentOf: { common: CommonConfig; value: string | undefined } | undefined;

  /** The setup of the ECS schema: `.schema(...)`, `.attach()`. */
  static create(name?: string): LogSchemaSetup<EcsSchemaProvider, EcsTarget> {
    const factory: ProviderFactory<EcsSchemaProvider, LogSchemaSetupOptions<EcsTarget>> = (o, n) =>
      new EcsSchemaProvider(n, o.schema);
    return new LogSchemaSetup(name, factory);
  }

  /** The schema technology `ecs`. */
  protected constructor(name: string | undefined, options?: LogSchemaOptions<EcsTarget>) {
    super('ecs', name, options);
  }

  /** The record as a nested ECS object, without empty fields. */
  toObject(record: LogRecord): Record<string, unknown> {
    const { error, context } = record;
    const mapped = record.mapped ?? {};
    const contextId = context?.contextId;
    const flat: Record<string, unknown> = {
      '@timestamp': record.time.toISOString(),
      'log.level': record.level,
      'log.logger': record.logger,
      message: record.message,
      'ecs.version': '8.11.0',
      tags: record.tags,
      'service.name': systemInfo.serviceName,
      'service.version': systemInfo.version,
      'service.environment': this._environment(),
      'cloud.region': this._region(),
      'host.hostname': systemInfo.hostname,
      'process.pid': systemInfo.pid,
      'process.thread.id': typeof contextId === 'number' ? contextId : undefined,
      'ctx.contextId': typeof contextId === 'string' ? contextId : undefined,
      'event.duration':
        record.durationMs === undefined ? undefined : Math.round(record.durationMs * 1_000_000),
      'event.category':
        error?.group === undefined || CATEGORIES[error.group] === undefined
          ? undefined
          : [CATEGORIES[error.group]],
      'error.type': error?.name,
      'error.code': error?.code,
      'error.message': error?.message,
      'error.stack_trace': error?.stack,
      'ctx.errorGroup': error?.group,
      'ctx.alreadyLogged': error?.alreadyLogged === undefined ? undefined : true,
      'ctx.errorWhere': error?.where,
      'ctx.errorOrigin.kind': error?.origin?.kind,
      'ctx.errorOrigin.contextId':
        error?.origin?.contextId === undefined ? undefined : String(error.origin.contextId),
      'ctx.errorOrigin.correlationId': error?.origin?.correlationId,
      'ctx.errorOrigin.traceId': error?.origin?.traceId,
      'ctx.errorOrigin.spanId': error?.origin?.spanId,
      'ctx.causes': this._json(error?.causes),
      'ctx.errorItems': this._json(error?.items),
      'ctx.params': this._json(error?.params),
      'trace.id': context?.traceId,
      'span.id': context?.spanId,
      'ctx.kind': context?.kind,
      'ctx.correlationId': context?.correlationId,
      'ctx.contextPath': context?.contextPath?.join('>'),
      'ctx.truncated': record.truncated,
      'ctx.fields': this._json(record.fields),
      'ctx.problems': this._json(record.problems),
      // The call fields under the names the span of the call carries too.
      ...record.attributes,
      ...mapped,
    };
    return this._nest(flat);
  }

  /**
   * The Elasticsearch component template of `ECS_FIELDS` and of the call attributes of the
   * packages loaded (`callAttributes.fields()`), to attach to the log index or data stream.
   */
  buildTemplate(): EcsComponentTemplate {
    const properties: Record<string, EcsMapping> = {};
    const fields: Record<string, EcsFieldType> = { ...ECS_FIELDS };
    for (const field of callAttributes.fields()) {
      fields[field.attribute] ??= this._fieldTypeOf(field.type);
    }
    for (const [path, type] of Object.entries(fields)) {
      const segments = path.split('.');
      let parent = properties;
      for (const segment of segments.slice(0, -1)) {
        const node = (parent[segment] ??= segment === 'ctx' ? { dynamic: false } : {});
        parent = (node as { properties?: Record<string, EcsMapping> }).properties ??= {};
      }
      parent[segments[segments.length - 1] ?? path] = { type };
    }
    // Labels are named by the application; the dynamic template maps each one as a keyword.
    properties['labels'] = { dynamic: true, properties: {} };
    return {
      template: {
        mappings: {
          dynamic_templates: [
            {
              labels: {
                path_match: 'labels.*',
                match_mapping_type: 'string',
                mapping: { type: 'keyword' },
              },
            },
          ],
          properties,
        },
      },
      _meta: { description: 'Log fields of the Leyyo ECS schema' },
    };
  }

  protected createTarget(out: Record<string, unknown>): EcsTarget {
    const labels: Record<string, string> = {};
    const custom: Record<string, unknown> = {};
    return {
      field: (name, value) => {
        if (value !== undefined) {
          out[name] = value;
        }
      },
      label: (name, value) => {
        if (value !== undefined) {
          labels[name] = typeof value === 'string' ? value : JSON.stringify(value);
          out['labels'] = labels;
        }
      },
      extra: (name, value) => {
        if (value !== undefined) {
          custom[name] = value;
          out['ctx.custom'] = custom;
        }
      },
    };
  }

  /** The Elasticsearch type of a call attribute: numbers, booleans, else keywords. */
  private _fieldTypeOf(type: unknown): EcsFieldType {
    if (type === 'leyyo.core.Integer' || type === 'number') {
      return 'long';
    }
    return type === 'boolean' ? 'boolean' : 'keyword';
  }

  /**
   * `DEPLOY_ENV`, else `NODE_ENV`, only when really set (their default never counts). The report
   * of the config is read once per loaded config, not for every line.
   */
  private _environment(): string | undefined {
    if (!config.isLoaded) {
      return undefined;
    }
    const common = config.get(CommonConfig);
    if (this._environmentOf?.common === common) {
      return this._environmentOf.value;
    }
    const filled = new Set(
      config
        .report()
        .filter((r) => r.status === 'filled')
        .map((r) => r.key),
    );
    const value = filled.has('DEPLOY_ENV')
      ? common.deployEnv
      : filled.has('NODE_ENV')
        ? common.nodeEnv
        : undefined;
    this._environmentOf = { common, value };
    return value;
  }

  /** `region` of `CommonConfig`, once the config is loaded. */
  private _region(): string | undefined {
    return config.isLoaded ? config.get(CommonConfig).region : undefined;
  }

  /** A value as a JSON text, or nothing when it is empty. */
  private _json(value: unknown): string | undefined {
    if (
      value === undefined ||
      (typeof value === 'object' && value !== null && Object.keys(value).length === 0)
    ) {
      return undefined;
    }
    return JSON.stringify(value);
  }

  /** Dotted keys become nested objects; `ctx.custom` written as an object becomes a JSON text. */
  private _nest(flat: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [path, raw] of Object.entries(flat)) {
      const value = path === 'ctx.custom' && typeof raw === 'object' ? this._json(raw) : raw;
      if (value === undefined) {
        continue;
      }
      const segments = path.split('.');
      let parent = out;
      for (const segment of segments.slice(0, -1)) {
        const next = parent[segment];
        parent = (
          typeof next === 'object' && next !== null ? next : (parent[segment] = {})
        ) as Record<string, unknown>;
      }
      parent[segments[segments.length - 1] ?? path] = value;
    }
    return out;
  }
}
