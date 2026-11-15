import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { config, logger, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { pino, PinoWriterProvider } from '@leyyo/log-pino';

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
    rmSync(dir, { recursive: true, force: true });
  });
  return join(dir, 'app.log');
}

afterEach(() => {
  logger.$testReset();
  config.$testReset();
});

describe('[1.1] pino writer', () => {
  it('[1.1.1] writes the schema line as it is, without fields of pino', async () => {
    const { stream, lines } = collector();
    logger.setFormat('json');
    PinoWriterProvider.create().pino({ destination: stream }).attach();
    expect(provider.report()['log-writer']).toBe('pino');
    logger.named('Orders').info('order created', { orderId: 7 });
    logger.debug('not written');
    await logger.flush();
    expect(lines()).toEqual([
      {
        time: expect.any(String) as string,
        level: 'info',
        logger: 'Orders',
        message: 'order created',
        fields: { orderId: 7 },
      },
    ]);
  });

  it('[1.1.2] writes to a file through pino.destination', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leyyo-pino-'));
    onTestFinished(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const file = join(dir, 'app.log');
    logger.setFormat('json');
    PinoWriterProvider.create().pino({ destination: file, sync: true }).attach();
    logger.warn('disk line', { n: 1 });
    await logger.flush();
    const [line] = readFileSync(file, 'utf8').trim().split('\n');
    expect(JSON.parse(line ?? '')).toMatchObject({
      level: 'warn',
      message: 'disk line',
      fields: { n: 1 },
    });
  });

  it('[1.1.3] writes JSON only: text fails at start on a server', () => {
    const { stream } = collector();
    PinoWriterProvider.create().pino({ destination: stream }).attach();
    config.load({ sources: [testTool.source({ LOG_FORMAT: 'text' }, 'env')] });
    expect(() => {
      logger.verify();
    }).toThrow('log writer "pino" cannot write text');
  });

  it('[1.1.4] pino comes from this package', () => {
    expect(typeof pino).toBe('function');
    expect(typeof pino.destination).toBe('function');
  });
  it('[1.1.5] a failed stream does not crash the process; its lines go to the console', async () => {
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
      expect(lines()).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('ENOSPC');
      expect(out.mock.calls.map((c) => String(c[0]))).toEqual([
        expect.stringContaining('kept'),
        expect.stringContaining('kept too'),
      ]);
    } finally {
      out.mockRestore();
      warn.mockRestore();
    }
  });

  it('[1.1.6] a stream that does not keep up gets a bounded amount; the rest is dropped and counted', () => {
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
      expect(stream.writableLength).toBeLessThan(1200);
      expect(writer.dropped.lines).toBeGreaterThan(80);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('dropped');
    } finally {
      warn.mockRestore();
    }
  });

  it('[1.1.7] writes again once the stream drained', async () => {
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
      expect(writer.dropped.lines).toBe(1);
      while (pending.length > 0) {
        pending.shift()?.();
      }
      await new Promise((r) => setImmediate(r));
      logger.info('after the drain');
      expect(writer.dropped.lines).toBe(1);
      expect(chunks.join('')).toContain('after the drain');
    } finally {
      warn.mockRestore();
    }
  });

  it('[1.1.8] pino.destination gets a buffer limit (16 MiB by default); what passes it is dropped and counted', async () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      logger.setFormat('json');
      const byDefault = PinoWriterProvider.create().pino({ destination: logFile() }).attach();
      expect((byDefault.native as unknown as { maxLength: number }).maxLength).toBe(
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
      expect(writer.dropped.lines).toBe(2);
      // SonicBoom opens the file asynchronously; with every line dropped it may not exist yet.
      expect(existsSync(file) ? readFileSync(file, 'utf8') : '').toBe('');
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('[1.1.9] LOG_PINO_MAX_BUFFER_BYTES applies once the config is loaded; the option wins', () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      logger.setFormat('json');
      const writer = PinoWriterProvider.create().pino({ destination: logFile() }).attach();
      config.load({ sources: [testTool.source({ LOG_PINO_MAX_BUFFER_BYTES: '10' }, 'env')] });
      logger.info('longer than ten bytes');
      expect(writer.dropped.lines).toBe(1);
      expect((writer.native as unknown as { maxLength: number }).maxLength).toBe(10);
      logger.$testReset();
      const byOption = PinoWriterProvider.create()
        .pino({ destination: logFile(), maxBufferBytes: 100_000 })
        .attach();
      logger.info('kept');
      expect(byOption.dropped.lines).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });

  it(
    '[1.1.10] a transport whose worker does not keep up keeps a bounded amount in memory',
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
        expect(writer.dropped.lines).toBeGreaterThan(0);
        expect(warn).toHaveBeenCalledTimes(1);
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
});
