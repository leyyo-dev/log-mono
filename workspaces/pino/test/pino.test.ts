import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { config, logger, provider, type ConfigSource } from '@leyyo/core';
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

function source(values: Record<string, unknown>): ConfigSource {
  return { name: 'env', keys: () => Object.keys(values), get: (key) => values[key] };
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
    config.load({ sources: [source({ LOG_FORMAT: 'text' })] });
    expect(() => {
      logger.verify();
    }).toThrow('log writer "pino" cannot write text');
  });

  it('[1.1.4] pino comes from this package', () => {
    expect(typeof pino).toBe('function');
    expect(typeof pino.destination).toBe('function');
  });
});
