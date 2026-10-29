import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { logger } from '@leyyo/core';
import { StdoutWriterProvider } from '@leyyo/log-stdout';

/** A stream that keeps what is written to it. */
function collector(): { stream: Writable; chunks: string[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString());
      done();
    },
  });
  return { stream, chunks };
}

afterEach(() => {
  logger.$testReset();
});

describe('[1.1] stdout writer', () => {
  it('[1.1.1] buffers lines and writes them together', async () => {
    const { stream, chunks } = collector();
    logger.setFormat('json');
    StdoutWriterProvider.create().stdout({ stream }).attach();
    logger.info('first', { n: 1 });
    logger.info('second', { n: 2 });
    expect(chunks).toHaveLength(0);
    await logger.flush();
    expect(chunks).toHaveLength(1);
    const lines = (chunks[0] ?? '')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as unknown);
    expect(lines).toMatchObject([
      { message: 'first', fields: { n: 1 } },
      { message: 'second', fields: { n: 2 } },
    ]);
  });

  it('[1.1.2] is the writer of the logger once attached', () => {
    const { stream } = collector();
    const writer = StdoutWriterProvider.create().stdout({ stream }).attach();
    expect(logger.writer).toBe(writer);
  });
});
