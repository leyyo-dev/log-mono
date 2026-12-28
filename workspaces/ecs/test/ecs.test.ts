import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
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
import { testMatch, testTool } from '@leyyo/core/testing';
import { EcsSchemaProvider } from '@leyyo/log-ecs';

const ctx = defineAslRules<{ userId: string; tenantId: string; locale: string }>(
  'log-ecs.test.Ctx',
  {
    userId: 'leyyo.core.PlainText',
    tenantId: 'leyyo.core.PlainText',
    locale: 'leyyo.core.PlainText',
  },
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
  config.load({ sources: [testTool.source({ DEPLOY_ENV: value })] });
}

describe('ECS schema', () => {
  test('[log-t7] writes ECS names, the service, the error and JSON texts for the rest', () => {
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
    testMatch.same(out, {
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

  test('[log-t8] the context mapping puts values on ECS fields, labels or extra values', () => {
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
    testMatch.same(line['user'], { id: 'u-42' });
    testMatch.same(line['labels'], { tenant: 't1' });
    assert.equal((line['ctx'] as Record<string, unknown>)['custom'], '{"locale":"tr"}');
  });

  test('[log-t9] the index template maps every field; ctx is never mapped dynamically', () => {
    const template = EcsSchemaProvider.create().attach().buildTemplate();
    const { properties } = template.template.mappings;
    testMatch.same(properties['@timestamp'], { type: 'date' });
    testMatch.same(properties['log']?.properties?.['level'], { type: 'keyword' });
    assert.equal(properties['ctx']?.dynamic, false);
    testMatch.same(properties['ctx'].properties?.['fields'], { type: 'text' });
    assert.equal(properties['labels']?.dynamic, true);
  });

  test('[log-t10] a writer writes JSON lines in ECS once the schema is defined', () => {
    const lines = logger.$testCapture();
    const ecs = EcsSchemaProvider.create().attach();
    assert.equal(provider.report()['log-schema'], 'ecs');
    logger.error('failed', new BaseError('Denied', { $group: 'security' }));
    const line = ecs.toObject(first(lines));
    testMatch.same(line['event'], { category: ['authentication'] });
  });

  test('[log-t11] the ids of the active span go to trace.id and span.id', () => {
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
    testMatch.same(out['trace'], { id: '4bf92f3577b34da6a3ce929d0e0e4736' });
    testMatch.same(out['span'], { id: '00f067aa0ba902b7' });
    assert.ok('trace' in ecs.buildTemplate().template.mappings.properties);
  });

  test('[log-t102] the call an error was created in goes to ctx.errorOrigin', () => {
    const ecs = EcsSchemaProvider.create().attach();
    const out = ecs.toObject({
      level: 'error',
      time: new Date('2026-12-28T10:00:00.000Z'),
      message: 'kept error',
      error: {
        name: 'leyyo.core.BaseError',
        message: 'db down',
        origin: { kind: 'http', contextId: 7, correlationId: 'c-1', traceId: 'a'.repeat(32) },
      },
    });
    testMatch.like(out['ctx'], {
      errorOrigin: {
        kind: 'http',
        contextId: '7',
        correlationId: 'c-1',
        traceId: 'a'.repeat(32),
      },
    });
  });

  test('[log-t12] call attributes are written as ECS fields and typed in the template', () => {
    // Defining the fields registers their attributes.
    defineAslRules<{ route: string; attempt: number }>('log-ecs.test.Call', {
      route: { type: 'leyyo.core.PlainText', attribute: 'http.route' },
      attempt: { type: 'leyyo.core.Integer', attribute: 'test.attempt' },
    });
    const ecs = EcsSchemaProvider.create().attach();
    const out = ecs.toObject({
      level: 'info',
      time: new Date('2026-11-09T10:00:00.000Z'),
      message: 'in a call',
      attributes: { 'http.route': '/orders/:id', 'test.attempt': 2 },
    });
    testMatch.same(out['http'], { route: '/orders/:id' });
    testMatch.same(out['test'], { attempt: 2 });
    const properties = ecs.buildTemplate().template.mappings.properties as Record<
      string,
      { properties?: Record<string, { type?: string }> }
    >;
    testMatch.same(properties['http']?.properties?.['route'], { type: 'keyword' });
    testMatch.same(properties['test']?.properties?.['attempt'], { type: 'long' });
  });

  test('[log-t13] the line of a developer error and the errors of a MultipleError are written', () => {
    const ecs = EcsSchemaProvider.create().attach();
    const out = ecs.toObject({
      level: 'error',
      time: new Date('2026-11-14T10:00:00.000Z'),
      message: 'several failed',
      error: {
        name: 'leyyo.core.MultipleError',
        message: '2 errors',
        where: 'src/orders.ts:12',
        items: [
          { name: 'NotFoundError', message: 'order 1 was not found', params: { id: 1 } },
          { name: 'ConflictError', message: 'order 2 changed' },
        ],
      },
    });
    const ctxOut = out['ctx'] as Record<string, unknown>;
    assert.equal(ctxOut['errorWhere'], 'src/orders.ts:12');
    testMatch.same(JSON.parse(ctxOut['errorItems'] as string), [
      { name: 'NotFoundError', message: 'order 1 was not found', params: { id: 1 } },
      { name: 'ConflictError', message: 'order 2 changed' },
    ]);
    const { properties } = ecs.buildTemplate().template.mappings;
    testMatch.same(properties['ctx']?.properties?.['errorWhere'], { type: 'keyword' });
    testMatch.same(properties['ctx']?.properties?.['errorItems'], { type: 'text' });
  });

  test('[log-t81] the template types the Kafka fields of a listener line without @leyyo/broker-kafka loaded', () => {
    const { properties } = EcsSchemaProvider.create().attach().buildTemplate().template.mappings;
    const messaging = properties['messaging']?.properties ?? {};
    testMatch.same(messaging['destination']?.properties?.['partition'], {
      properties: { id: { type: 'long' } },
    });
    testMatch.same(messaging['kafka'], { properties: { offset: { type: 'keyword' } } });
  });

  test('[log-t14] every label is mapped as a keyword by a dynamic template', () => {
    const { mappings } = EcsSchemaProvider.create().attach().buildTemplate().template;
    testMatch.same(mappings.dynamic_templates, [
      {
        labels: {
          path_match: 'labels.*',
          match_mapping_type: 'string',
          mapping: { type: 'keyword' },
        },
      },
    ]);
  });

  test('[log-t15] the environment follows a config loaded again', () => {
    const ecs = EcsSchemaProvider.create().attach();
    const line = (): Record<string, unknown> =>
      ecs.toObject({ level: 'info', time: new Date(), message: 'x' });
    loadDeployEnv('staging');
    testMatch.like(line()['service'], { environment: 'staging' });
    testMatch.like(line()['service'], { environment: 'staging' });
    config.$testReset();
    loadDeployEnv('production');
    testMatch.like(line()['service'], { environment: 'production' });
  });
});
