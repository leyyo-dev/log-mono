import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { BaseError, config, logger, provider, type LogRecord } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SeverityNumber } from '@opentelemetry/api';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { OtelWriterProvider } from '@leyyo/log-otel';

let writer: OtelWriterProvider | undefined;

afterEach(async () => {
  await writer?.$testClose();
  writer = undefined;
  logger.$testReset();
  config.$testReset();
});

/** Attaches a writer that exports each line at once into memory. */
function attach(): InMemoryLogRecordExporter {
  const exporter = new InMemoryLogRecordExporter();
  writer = OtelWriterProvider.create().otel({ exporter, isImmediate: true }).attach();
  return exporter;
}

describe('OpenTelemetry writer', () => {
  test('[log-t84] a line is a log record: severity, body, fields, error and logger as scope', () => {
    config.load({ sources: [testTool.source({})] });
    const exporter = attach();
    assert.equal(provider.report()['log-writer'], 'otel');
    logger.named('Orders').info('order created', { orderId: 7, at: new Date(0) });
    logger.named('Orders').error('order failed', new BaseError('Denied', { reason: 'limit' }));
    const [created, failed] = exporter.getFinishedLogRecords();
    assert.ok(created !== undefined && failed !== undefined);
    assert.equal(created.body, 'order created');
    assert.equal(created.severityNumber, SeverityNumber.INFO);
    assert.equal(created.instrumentationScope.name, 'Orders');
    testMatch.like(created.attributes, { orderId: 7, at: '1970-01-01T00:00:00.000Z' });
    assert.equal(failed.severityNumber, SeverityNumber.ERROR);
    testMatch.like(failed.attributes, {
      'exception.type': 'leyyo.core.BaseError',
      'exception.message': 'Denied',
      'leyyo.error.params': { reason: 'limit' },
    });
  });

  test('[log-t85] a line of a traced call joins its span and carries the context ids', () => {
    const exporter = new InMemoryLogRecordExporter();
    writer = OtelWriterProvider.create().otel({ exporter, isImmediate: true }).attach();
    const record: LogRecord = {
      level: 'warn',
      time: new Date('2026-12-16T10:00:00.000Z'),
      message: 'in a span',
      context: {
        kind: 'http',
        correlationId: 'c-1',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
      },
    };
    writer.$leyyo.accept({ record, json: () => ({}), text: () => '' }, 'json');
    const [line] = exporter.getFinishedLogRecords();
    assert.ok(line !== undefined);
    testMatch.like(line.spanContext, {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
    });
    testMatch.like(line.attributes, {
      'leyyo.correlation_id': 'c-1',
      'leyyo.context.kind': 'http',
    });
  });
});
