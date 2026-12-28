import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { BaseError, config, logger, provider, type LogRecord } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SeverityNumber } from '@opentelemetry/api';
import { InMemoryLogRecordExporter, type LogRecordExporter } from '@opentelemetry/sdk-logs';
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

  test('[log-t103] the call an error was created in is told under leyyo.error.origin', () => {
    const exporter = new InMemoryLogRecordExporter();
    writer = OtelWriterProvider.create().otel({ exporter, isImmediate: true }).attach();
    const record: LogRecord = {
      level: 'error',
      time: new Date('2026-12-28T10:00:00.000Z'),
      message: 'kept error',
      error: {
        name: 'leyyo.core.BaseError',
        message: 'db down',
        origin: { kind: 'http', contextId: 7, correlationId: 'c-1', traceId: 'a'.repeat(32) },
      },
    };
    writer.$leyyo.accept({ record, json: () => ({}), text: () => '' }, 'json');
    testMatch.like(exporter.getFinishedLogRecords()[0]?.attributes, {
      'leyyo.error.origin.kind': 'http',
      'leyyo.error.origin.context_id': '7',
      'leyyo.error.origin.correlation_id': 'c-1',
      'leyyo.error.origin.trace_id': 'a'.repeat(32),
    });
  });
});

describe('lines that do not reach the Collector', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** An exporter that counts the lines it is given and answers later; a stopped one with an error. */
  const countingExporter = (): { exporter: LogRecordExporter; given: () => number } => {
    const memory = new InMemoryLogRecordExporter();
    let given = 0;
    return {
      exporter: {
        export: (lines, answer) => {
          given += lines.length;
          setImmediate(() => {
            memory.export(lines, answer);
          });
        },
        forceFlush: () => Promise.resolve(),
        shutdown: () => memory.shutdown(),
      },
      given: () => given,
    };
  };

  /** What the writer says on stderr. */
  const stderrOf = (): (() => string) => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    return () => write.mock.calls.map((c) => String(c[0])).join('');
  };

  const writeLines = (count: number): void => {
    for (let index = 0; index < count; index++) {
      logger.named('Orders').info('order created');
    }
  };

  test('[log-t91] the lines a full queue does not take are counted in dropped and reported on stderr', async () => {
    config.load({ sources: [testTool.source({})] });
    const said = stderrOf();
    const { exporter, given } = countingExporter();
    writer = OtelWriterProvider.create().otel({ exporter }).attach();
    writeLines(10_000);
    await writer.flush();
    await testTool.settle(50);
    assert.ok(given() < 10_000);
    assert.equal(writer.dropped.lines, 10_000 - given());
    assert.match(said(), /the queue of 2048 lines is full/);
  });

  test('[log-t92] the lines of an export that failed are counted and reported with the reason', async () => {
    config.load({ sources: [testTool.source({})] });
    const said = stderrOf();
    const { exporter, given } = countingExporter();
    await exporter.shutdown();
    writer = OtelWriterProvider.create().otel({ exporter }).attach();
    writeLines(100);
    await writer.flush();
    assert.equal(given(), 100);
    assert.equal(writer.dropped.lines, 100);
    assert.match(said(), /100 lines .*the export failed \(.*stopped/);
  });

  test('[log-t95] flush, as at shutdown, tells the losses since the last report without waiting for the minute', async () => {
    config.load({ sources: [testTool.source({})] });
    const said = stderrOf();
    const { exporter } = countingExporter();
    await exporter.shutdown();
    writer = OtelWriterProvider.create().otel({ exporter }).attach();
    writeLines(10);
    await writer.flush();
    writeLines(7);
    await writer.flush();
    assert.match(said(), /7 lines dropped since the last report, 17 in all/);
    // Nothing new to tell.
    const before = said();
    await writer.flush();
    assert.equal(said(), before);
  });

  test('[log-t93] LOG_OTEL_MAX_QUEUE_SIZE and LOG_OTEL_BATCH_SIZE size the queue and the batches; the options win', async () => {
    config.load({
      sources: [testTool.source({ LOG_OTEL_MAX_QUEUE_SIZE: '20000', LOG_OTEL_BATCH_SIZE: '100' })],
    });
    const { exporter, given } = countingExporter();
    const sizes: number[] = [];
    const sized: LogRecordExporter = {
      ...exporter,
      export: (lines, answer) => {
        sizes.push(lines.length);
        exporter.export(lines, answer);
      },
    };
    writer = OtelWriterProvider.create().otel({ exporter: sized, batchSize: 5000 }).attach();
    writeLines(10_000);
    await writer.flush();
    await testTool.settle(50);
    assert.equal(given(), 10_000);
    assert.equal(Math.max(...sizes), 5000);
    assert.equal(writer.dropped.lines, 0);
  });
});
