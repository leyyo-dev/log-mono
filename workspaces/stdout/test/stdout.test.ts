import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

/** A stream that never takes a write, so it always needs a drain. */
function stuck(): Writable {
  return new Writable({
    highWaterMark: 1,
    write() {
      // never done
    },
  });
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

  it('[1.1.3] flush returns when the stream fails or closes instead of waiting for a drain', async () => {
    const failing = stuck();
    StdoutWriterProvider.create().stdout({ stream: failing }).attach();
    logger.info('first');
    const flushed = logger.flush();
    failing.destroy(Object.assign(new Error('gone'), { code: 'EPIPE' }));
    await expect(flushed).resolves.toBeUndefined();
    logger.$testReset();
    const closing = stuck();
    StdoutWriterProvider.create().stdout({ stream: closing }).attach();
    logger.info('first');
    const closed = logger.flush();
    closing.destroy();
    await expect(closed).resolves.toBeUndefined();
  });

  it('[1.1.4] flush gives up after a timeout when the stream never drains', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      StdoutWriterProvider.create().stdout({ stream: stuck() }).attach();
      logger.info('first');
      const flushed = logger.flush();
      await vi.advanceTimersByTimeAsync(5000);
      await expect(flushed).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('[1.1.5] EPIPE does not crash the process and stops the writes, without a warning', async () => {
    const { stream, chunks } = collector();
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      StdoutWriterProvider.create().stdout({ stream }).attach();
      stream.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));
      logger.info('dropped');
      await logger.flush();
      expect(chunks).toHaveLength(0);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('[1.1.6] another stream error is reported once on stderr', () => {
    const { stream } = collector();
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      StdoutWriterProvider.create().stdout({ stream }).attach();
      stream.emit('error', Object.assign(new Error('no space'), { code: 'ENOSPC' }));
      stream.emit('error', Object.assign(new Error('no space'), { code: 'ENOSPC' }));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('no space');
    } finally {
      warn.mockRestore();
    }
  });

  it('[1.1.7] buffered lines of any stream are drained on exit; the listener goes once they are written', async () => {
    const { stream, chunks } = collector();
    const before = process.listenerCount('exit');
    StdoutWriterProvider.create().stdout({ stream }).attach();
    logger.info('first');
    expect(process.listenerCount('exit')).toBe(before + 1);
    process.listeners('exit').at(-1)?.call(process, 0);
    expect(process.listenerCount('exit')).toBe(before);
    await logger.flush();
    expect(chunks.join('')).toContain('first');
  });
});
