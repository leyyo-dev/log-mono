import { afterEach, describe, expect, it } from 'vitest';
import {
  asl,
  BaseError,
  config,
  defineAslRules,
  logger,
  provider,
  systemInfo,
  type LogRecord,
} from '@leyyo/core';
import { EcsSchemaProvider } from '@leyyo/log-ecs';

const ctx = defineAslRules<{ userId: string; tenantId: string; locale: string }>(
  'log-ecs.test.Ctx',
  { userId: 'text', tenantId: 'text', locale: 'text' },
);

/** The first captured line; a test without one fails here. */
function first(lines: readonly LogRecord[]): LogRecord {
  const [record] = lines;
  if (record === undefined) {
    throw new BaseError('no line was written');
  }
  return record;
}

afterEach(() => {
  logger.$testReset();
  config.$testReset();
});

/** A config with `DEPLOY_ENV` set to `value`. */
function loadDeployEnv(value: string): void {
  config.load({
    sources: [
      {
        name: 'test',
        keys: () => ['DEPLOY_ENV'],
        get: (key: string) => (key === 'DEPLOY_ENV' ? value : undefined),
      },
    ],
  });
}

describe('[1.1] ECS schema', () => {
  it('[1.1.1] writes ECS names, the service, the error and JSON texts for the rest', () => {
    const ecs = EcsSchemaProvider.create().attach();
    const out = ecs.toObject({
      level: 'error',
      time: new Date('2026-10-26T10:00:00.000Z'),
      logger: 'OrderService',
      message: 'save failed',
      fields: { orderId: 7 },
      durationMs: 1.5,
      tags: ['audit'],
      error: {
        name: 'DbError',
        code: 'orders.db',
        group: 'connection',
        message: 'db down',
        stack: 'DbError: db down\n    at ~/orders/service:42:7',
        params: { table: 'orders' },
      },
      context: { kind: 'http', contextId: 4, contextPath: [1, 4], correlationId: 'c-1' },
      truncated: true,
    });
    expect(out).toEqual({
      '@timestamp': '2026-10-26T10:00:00.000Z',
      log: { level: 'error', logger: 'OrderService' },
      message: 'save failed',
      ecs: { version: '8.11.0' },
      tags: ['audit'],
      service: { name: systemInfo.serviceName, version: systemInfo.version },
      host: { hostname: systemInfo.hostname },
      process: { pid: systemInfo.pid, thread: { id: 4 } },
      event: { duration: 1_500_000, category: ['network'] },
      error: {
        type: 'DbError',
        code: 'orders.db',
        message: 'db down',
        stack_trace: 'DbError: db down\n    at ~/orders/service:42:7',
      },
      ctx: {
        errorGroup: 'connection',
        params: '{"table":"orders"}',
        kind: 'http',
        correlationId: 'c-1',
        contextPath: '1>4',
        truncated: true,
        fields: '{"orderId":7}',
      },
    });
  });

  it('[1.1.2] the context mapping puts values on ECS fields, labels or extra values', () => {
    const lines = logger.$testCapture();
    const ecs = EcsSchemaProvider.create()
      .schema({
        context: (read, to) => {
          to.field('user.id', read(ctx.tokens.userId));
          to.label('tenant', read(ctx.tokens.tenantId));
          to.extra('locale', read(ctx.tokens.locale));
        },
      })
      .attach();
    asl.run('http', () => {
      ctx.set('userId', 'u-42');
      ctx.set('tenantId', 't1');
      ctx.set('locale', 'tr');
      logger.info('signed in');
    });
    const line = ecs.toObject(first(lines));
    expect(line['user']).toEqual({ id: 'u-42' });
    expect(line['labels']).toEqual({ tenant: 't1' });
    expect((line['ctx'] as Record<string, unknown>)['custom']).toBe('{"locale":"tr"}');
  });

  it('[1.1.3] the index template maps every field; ctx is never mapped dynamically', () => {
    const template = EcsSchemaProvider.create().attach().buildTemplate();
    const { properties } = template.template.mappings;
    expect(properties['@timestamp']).toEqual({ type: 'date' });
    expect(properties['log']?.properties?.['level']).toEqual({ type: 'keyword' });
    expect(properties['ctx']?.dynamic).toBe(false);
    expect(properties['ctx']?.properties?.['fields']).toEqual({ type: 'text' });
    expect(properties['labels']?.dynamic).toBe(true);
  });

  it('[1.1.4] a writer writes JSON lines in ECS once the schema is defined', () => {
    const lines = logger.$testCapture();
    const ecs = EcsSchemaProvider.create().attach();
    expect(provider.report()['log-schema']).toBe('ecs');
    logger.error('failed', new BaseError('Denied', { $group: 'security' }));
    const line = ecs.toObject(first(lines));
    expect(line['event']).toEqual({ category: ['authentication'] });
  });

  it('[1.1.5] the ids of the active span go to trace.id and span.id', () => {
    const ecs = EcsSchemaProvider.create().attach();
    const out = ecs.toObject({
      level: 'info',
      time: new Date('2026-11-09T10:00:00.000Z'),
      message: 'in a span',
      context: {
        kind: 'http',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
      },
    });
    expect(out['trace']).toEqual({ id: '4bf92f3577b34da6a3ce929d0e0e4736' });
    expect(out['span']).toEqual({ id: '00f067aa0ba902b7' });
    expect(ecs.buildTemplate().template.mappings.properties).toHaveProperty('trace');
  });

  it('[1.1.6] call attributes are written as ECS fields and typed in the template', () => {
    // Defining the fields registers their attributes.
    defineAslRules<{ route: string; attempt: number }>('log-ecs.test.Call', {
      route: { type: 'text', attribute: 'http.route' },
      attempt: { type: 'integer', attribute: 'test.attempt' },
    });
    const ecs = EcsSchemaProvider.create().attach();
    const out = ecs.toObject({
      level: 'info',
      time: new Date('2026-11-09T10:00:00.000Z'),
      message: 'in a call',
      attributes: { 'http.route': '/orders/:id', 'test.attempt': 2 },
    });
    expect(out['http']).toEqual({ route: '/orders/:id' });
    expect(out['test']).toEqual({ attempt: 2 });
    const properties = ecs.buildTemplate().template.mappings.properties as Record<
      string,
      { properties?: Record<string, { type?: string }> }
    >;
    expect(properties['http']?.properties?.['route']).toEqual({ type: 'keyword' });
    expect(properties['test']?.properties?.['attempt']).toEqual({ type: 'long' });
  });

  it('[1.1.7] the line of a developer error and the errors of a MultipleError are written', () => {
    const ecs = EcsSchemaProvider.create().attach();
    const out = ecs.toObject({
      level: 'error',
      time: new Date('2026-11-14T10:00:00.000Z'),
      message: 'several failed',
      error: {
        name: 'MultipleError',
        message: '2 errors',
        where: 'src/orders.ts:12',
        items: [
          { name: 'NotFoundError', message: 'order 1 was not found', params: { id: 1 } },
          { name: 'ConflictError', message: 'order 2 changed' },
        ],
      },
    });
    const ctxOut = out['ctx'] as Record<string, unknown>;
    expect(ctxOut['errorWhere']).toBe('src/orders.ts:12');
    expect(JSON.parse(ctxOut['errorItems'] as string)).toEqual([
      { name: 'NotFoundError', message: 'order 1 was not found', params: { id: 1 } },
      { name: 'ConflictError', message: 'order 2 changed' },
    ]);
    const { properties } = ecs.buildTemplate().template.mappings;
    expect(properties['ctx']?.properties?.['errorWhere']).toEqual({ type: 'keyword' });
    expect(properties['ctx']?.properties?.['errorItems']).toEqual({ type: 'text' });
  });

  it('[1.1.8] every label is mapped as a keyword by a dynamic template', () => {
    const { mappings } = EcsSchemaProvider.create().attach().buildTemplate().template;
    expect(mappings.dynamic_templates).toEqual([
      {
        labels: {
          path_match: 'labels.*',
          match_mapping_type: 'string',
          mapping: { type: 'keyword' },
        },
      },
    ]);
  });

  it('[1.1.9] the environment follows a config loaded again', () => {
    const ecs = EcsSchemaProvider.create().attach();
    const line = (): Record<string, unknown> =>
      ecs.toObject({ level: 'info', time: new Date(), message: 'x' });
    loadDeployEnv('staging');
    expect(line()['service']).toMatchObject({ environment: 'staging' });
    expect(line()['service']).toMatchObject({ environment: 'staging' });
    config.$testReset();
    loadDeployEnv('production');
    expect(line()['service']).toMatchObject({ environment: 'production' });
  });
});
