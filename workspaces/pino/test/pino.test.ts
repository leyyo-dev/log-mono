import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, config, logger, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { LogPinoConfig, pino, PinoWriterProvider } from '@leyyo/log-pino';

/** A stream that keeps the lines written to it. */
function collector(): { stream: Writable; lines: () => unknown[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString());
      done();
    },
  });
  const lines = () =>
    chunks
      .join('')
      .trim()
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as unknown);
  return { stream, lines };
}

/** A stream that never takes a write, so it always needs a drain. */
function stuck(): Writable {
  return new Writable({
    highWaterMark: 1,
    write() {
      // never done
    },
  });
}

/** A temporary folder for a log file, removed after the test. */
function logFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'leyyo-pino-'));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  return join(dir, 'app.log');
}

afterEach(() => {
  logger.$testReset();
  config.$testReset();
});

describe('pino writer', () => {
  test('[log-t29] writes the schema line as it is, without fields of pino', async () => {
    const { stream, lines } = collector();
    logger.setFormat('json');
    PinoWriterProvider.create().pino({ destination: stream }).attach();
    assert.equal(provider.report()['log-writer'], 'pino');
    logger.named('Orders').info('order created', { orderId: 7 });
    logger.debug('not written');
    await logger.flush();
    testMatch.same(lines(), [
      {
        time: testMatch.anyOf(String),
        level: 'info',
        logger: 'Orders',
        message: 'order created',
        fields: { orderId: 7 },
      },
    ]);
  });

  test('[log-t30] writes to a file through pino.destination', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leyyo-pino-'));
    onTestFinished(() => {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    });
    const file = join(dir, 'app.log');
    logger.setFormat('json');
    PinoWriterProvider.create().pino({ destination: file, sync: true }).attach();
    logger.warn('disk line', { n: 1 });
    await logger.flush();
    const [line] = readFileSync(file, 'utf8').trim().split('\n');
    testMatch.like(JSON.parse(line ?? ''), {
      level: 'warn',
      message: 'disk line',
      fields: { n: 1 },
    });
  });

  test('[log-t31] writes JSON only: text fails at start on a server', () => {
    const { stream } = collector();
    PinoWriterProvider.create().pino({ destination: stream }).attach();
    config.load({ sources: [testTool.source({ LOG_FORMAT: 'text' }, 'env')] });
    assert.throws(
      () => {
        logger.verify();
      },
      { message: /log writer "pino" cannot write text/ },
    );
  });

  test('[log-t32] pino comes from this package', () => {
    assert.equal(typeof pino, 'function');
    assert.equal(typeof pino.destination, 'function');
  });
  test('[log-t33] a failed stream does not crash the process; its lines go to the console', async () => {
    const { stream, lines } = collector();
    const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      logger.setFormat('json');
      PinoWriterProvider.create().pino({ destination: stream }).attach();
      // pino re-emits every stream error but EPIPE (a full disk, a dead transport worker).
      stream.emit('error', Object.assign(new Error('no space'), { code: 'ENOSPC' }));
      logger.info('kept');
      logger.info('kept too');
      await logger.flush();
      testMatch.same(lines(), []);
      assert.equal(warn.mock.calls.length, 1);
      assert.ok(String(warn.mock.calls[0]?.[0]).includes('ENOSPC'));
      testMatch.same(
        out.mock.calls.map((c) => String(c[0])),
        [testMatch.text('kept'), testMatch.text('kept too')],
      );
    } finally {
      out.mockRestore();
      warn.mockRestore();
    }
  });

  test('[log-t34] a stream that does not keep up gets a bounded amount; the rest is dropped and counted', () => {
    const stream = stuck();
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      logger.setFormat('json');
      const writer = PinoWriterProvider.create()
        .pino({ destination: stream, maxBufferBytes: 1000 })
        .attach();
      for (let index = 0; index < 100; index += 1) {
        logger.info('a line that waits', { index });
      }
      assert.ok(stream.writableLength < 1200);
      assert.ok(writer.dropped.lines > 80);
      assert.equal(warn.mock.calls.length, 1);
      assert.ok(String(warn.mock.calls[0]?.[0]).includes('dropped'));
    } finally {
      warn.mockRestore();
    }
  });

  test('[log-t35] writes again once the stream drained', async () => {
    const chunks: string[] = [];
    const pending: (() => void)[] = [];
    const stream = new Writable({
      highWaterMark: 1,
      write(chunk: Buffer, _encoding, done) {
        chunks.push(chunk.toString());
        pending.push(done);
      },
    });
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      logger.setFormat('json');
      const writer = PinoWriterProvider.create()
        .pino({ destination: stream, maxBufferBytes: 10 })
        .attach();
      logger.info('first');
      logger.info('dropped');
      assert.equal(writer.dropped.lines, 1);
      while (pending.length > 0) {
        pending.shift()?.();
      }
      await new Promise((r) => setImmediate(r));
      logger.info('after the drain');
      assert.equal(writer.dropped.lines, 1);
      assert.ok(chunks.join('').includes('after the drain'));
    } finally {
      warn.mockRestore();
    }
  });

  test('[log-t36] pino.destination gets a buffer limit (16 MiB by default); what passes it is dropped and counted', async () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      logger.setFormat('json');
      const byDefault = PinoWriterProvider.create().pino({ destination: logFile() }).attach();
      assert.equal(
        (byDefault.native as unknown as { maxLength: number }).maxLength,
        16 * 1024 * 1024,
      );
      logger.$testReset();
      const file = logFile();
      const writer = PinoWriterProvider.create()
        .pino({ destination: file, maxBufferBytes: 10 })
        .attach();
      logger.info('longer than ten bytes');
      logger.info('longer than ten bytes too');
      await logger.flush();
      assert.equal(writer.dropped.lines, 2);
      // SonicBoom opens the file asynchronously; with every line dropped it may not exist yet.
      assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : '', '');
      assert.equal(warn.mock.calls.length, 1);
    } finally {
      warn.mockRestore();
    }
  });

  test('[log-t37] LOG_PINO_MAX_BUFFER_BYTES applies once the config is loaded; the option wins', () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      logger.setFormat('json');
      const writer = PinoWriterProvider.create().pino({ destination: logFile() }).attach();
      config.load({ sources: [testTool.source({ LOG_PINO_MAX_BUFFER_BYTES: '10' }, 'env')] });
      logger.info('longer than ten bytes');
      assert.equal(writer.dropped.lines, 1);
      assert.equal((writer.native as unknown as { maxLength: number }).maxLength, 10);
      logger.$testReset();
      const byOption = PinoWriterProvider.create()
        .pino({ destination: logFile(), maxBufferBytes: 100_000 })
        .attach();
      logger.info('kept');
      assert.equal(byOption.dropped.lines, 0);
    } finally {
      warn.mockRestore();
    }
  });

  test(
    '[log-t38] a transport whose worker does not keep up keeps a bounded amount in memory',
    { timeout: 20_000 },
    async () => {
      const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        logger.setFormat('json');
        const writer = PinoWriterProvider.create()
          .pino({
            transport: { target: 'pino/file', options: { destination: '/dev/null' } },
            maxBufferBytes: 1024 * 1024,
          })
          .attach();
        // The worker cannot read while the loop runs: past thread-stream's shared buffer (4 MiB)
        // and the limit, lines are dropped instead of piling up in memory.
        const line = 'x'.repeat(100);
        for (let index = 0; index < 60_000; index += 1) {
          logger.info(line);
        }
        assert.ok(writer.dropped.lines > 0);
        assert.equal(warn.mock.calls.length, 1);
        // What was kept still reaches the worker; end() waits for it.
        const ended = new Promise((resolve) => {
          (writer.native as unknown as NodeJS.EventEmitter).once('close', resolve);
        });
        (writer.native as unknown as { end(): void }).end();
        await ended;
      } finally {
        warn.mockRestore();
      }
    },
  );

  test('[log-t39] a flush the stream never answers ends after flushTimeoutMs; LOG_PINO_FLUSH_TIMEOUT_MS by default', async () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const stream = Object.assign(collector().stream, { flush: () => undefined });
      const writer = PinoWriterProvider.create()
        .pino({ destination: stream, flushTimeoutMs: 50 })
        .attach();
      const startedAt = Date.now();
      await writer.flush();
      assert.ok(Date.now() - startedAt < 2_000);
      assert.ok(warn.mock.calls.some(([text]) => String(text).includes('log flush timed out')));
      config.load({ sources: [testTool.source({ LOG_PINO_FLUSH_TIMEOUT_MS: '7' }, 'env')] });
      assert.equal(config.get(LogPinoConfig).flushTimeoutMs, 7);
    } finally {
      warn.mockRestore();
    }
  });

  test('[log-t40] a stderr that throws while a flush timeout is reported neither throws nor hangs', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => {
      throw new Error('EPIPE');
    });
    try {
      const stream = Object.assign(collector().stream, { flush: () => undefined });
      const writer = PinoWriterProvider.create()
        .pino({ destination: stream, flushTimeoutMs: 20 })
        .attach();
      await assert.doesNotReject(writer.flush());
      assert.equal(write.mock.calls.length, 1);
      assert.ok(process.stderr.listenerCount('error') >= 1);
    } finally {
      write.mockRestore();
    }
  });

  test('[log-t64] a flush ends without leaving its deadline timer or background work behind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const answering = Object.assign(collector().stream, {
        flush: (done: () => void) => {
          done();
        },
      });
      const writer = PinoWriterProvider.create()
        .pino({ destination: answering, flushTimeoutMs: 1_000 })
        .attach();
      await writer.flush();
      assert.equal(vi.getTimerCount(), 0);

      logger.$testReset();
      const silent = Object.assign(collector().stream, { flush: () => undefined });
      const late = PinoWriterProvider.create()
        .pino({ destination: silent, flushTimeoutMs: 50 })
        .attach();
      const flushed = late.flush();
      assert.equal(vi.getTimerCount(), 1);
      await vi.advanceTimersByTimeAsync(50);
      await flushed;
      assert.equal(vi.getTimerCount(), 0);
      assert.equal(backgroundWork.pending, 0);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  test('[log-t65] drops are reported at once, then at most once a minute with the count since the last report', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      logger.setFormat('json');
      const writer = PinoWriterProvider.create()
        .pino({ destination: stuck(), maxBufferBytes: 10 })
        .attach();
      logger.info('first');
      logger.info('dropped 1');
      assert.equal(warn.mock.calls.length, 1);
      logger.info('dropped 2');
      logger.info('dropped 3');
      await vi.advanceTimersByTimeAsync(30_000);
      assert.equal(warn.mock.calls.length, 1);
      await vi.advanceTimersByTimeAsync(30_000);
      assert.equal(warn.mock.calls.length, 2);
      assert.ok(String(warn.mock.calls[1]?.[0]).includes('2 lines'));
      assert.equal(writer.dropped.lines, 3);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});
