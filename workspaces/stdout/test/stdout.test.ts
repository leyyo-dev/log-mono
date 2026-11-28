import { Writable } from 'node:stream';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, config, logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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

/** A stream that takes writes only when told to: `release()` finishes the pending ones. */
function gated(): { stream: Writable; chunks: string[]; release: () => void } {
  const chunks: string[] = [];
  const pending: (() => void)[] = [];
  const stream = new Writable({
    highWaterMark: 16,
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString());
      pending.push(done);
    },
  });
  const release = (): void => {
    while (pending.length > 0) {
      pending.shift()?.();
    }
  };
  return { stream, chunks, release };
}

afterEach(() => {
  logger.$testReset();
  config.$testReset();
});

describe('stdout writer', () => {
  test('[log-t49] buffers lines and writes them together', async () => {
    const { stream, chunks } = collector();
    logger.setFormat('json');
    StdoutWriterProvider.create().stdout({ stream }).attach();
    logger.info('first', { n: 1 });
    logger.info('second', { n: 2 });
    assert.equal(chunks.length, 0);
    await logger.flush();
    assert.equal(chunks.length, 1);
    const lines = (chunks[0] ?? '')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as unknown);
    testMatch.like(lines, [
      { message: 'first', fields: { n: 1 } },
      { message: 'second', fields: { n: 2 } },
    ]);
  });

  test('[log-t50] is the writer of the logger once attached', () => {
    const { stream } = collector();
    const writer = StdoutWriterProvider.create().stdout({ stream }).attach();
    assert.equal(logger.writer, writer);
  });

  test('[log-t51] flush returns when the stream fails or closes instead of waiting for a drain', async () => {
    const failing = stuck();
    StdoutWriterProvider.create().stdout({ stream: failing }).attach();
    logger.info('first');
    const flushed = logger.flush();
    failing.destroy(Object.assign(new Error('gone'), { code: 'EPIPE' }));
    await assert.doesNotReject(flushed);
    logger.$testReset();
    const closing = stuck();
    StdoutWriterProvider.create().stdout({ stream: closing }).attach();
    logger.info('first');
    const closed = logger.flush();
    closing.destroy();
    await assert.doesNotReject(closed);
  });

  test('[log-t52] flush gives up after a timeout when the stream never drains', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      StdoutWriterProvider.create().stdout({ stream: stuck() }).attach();
      logger.info('first');
      const flushed = logger.flush();
      await vi.advanceTimersByTimeAsync(5000);
      await assert.doesNotReject(flushed);
    } finally {
      vi.useRealTimers();
    }
  });

  test('[log-t53] EPIPE does not crash the process and stops the writes, without a warning', async () => {
    const { stream, chunks } = collector();
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      StdoutWriterProvider.create().stdout({ stream }).attach();
      stream.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));
      logger.info('dropped');
      await logger.flush();
      assert.equal(chunks.length, 0);
      assert.equal(warn.mock.calls.length, 0);
    } finally {
      warn.mockRestore();
    }
  });

  test('[log-t54] another stream error is reported once on stderr', () => {
    const { stream } = collector();
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      StdoutWriterProvider.create().stdout({ stream }).attach();
      stream.emit('error', Object.assign(new Error('no space'), { code: 'ENOSPC' }));
      stream.emit('error', Object.assign(new Error('no space'), { code: 'ENOSPC' }));
      assert.equal(warn.mock.calls.length, 1);
      assert.ok(String(warn.mock.calls[0]?.[0]).includes('no space'));
    } finally {
      warn.mockRestore();
    }
  });

  test('[log-t55] buffered lines of any stream are drained on exit; the listener goes once they are written', async () => {
    const { stream, chunks } = collector();
    const before = process.listenerCount('exit');
    StdoutWriterProvider.create().stdout({ stream }).attach();
    logger.info('first');
    assert.equal(process.listenerCount('exit'), before + 1);
    process.listeners('exit').at(-1)?.call(process, 0);
    assert.equal(process.listenerCount('exit'), before);
    await logger.flush();
    assert.ok(chunks.join('').includes('first'));
  });
  test('[log-t56] a stderr that fails too while the failure is reported does not crash the process', async () => {
    const { stream } = collector();
    const before = process.stderr.listeners('error');
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => {
      // A broken stderr reports its failure as an 'error' event, after the write returned.
      process.nextTick(() => {
        process.stderr.emit('error', Object.assign(new Error('stderr gone'), { code: 'EBADF' }));
      });
      return true;
    });
    try {
      StdoutWriterProvider.create().stdout({ stream }).attach();
      stream.emit('error', Object.assign(new Error('no space'), { code: 'ENOSPC' }));
      await new Promise((r) => setImmediate(r));
      assert.equal(write.mock.calls.length, 1);
    } finally {
      write.mockRestore();
      for (const listener of process.stderr.listeners('error')) {
        if (!before.includes(listener)) {
          process.stderr.off('error', listener as (e: unknown) => void);
        }
      }
    }
  });

  test('[log-t57] a stream that never drains keeps a bounded backlog; the rest is dropped and counted', () => {
    const stream = stuck();
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      logger.setFormat('json');
      const writer = StdoutWriterProvider.create()
        .stdout({ stream, isBuffered: false, maxBacklogBytes: 1000 })
        .attach();
      for (let index = 0; index < 100; index += 1) {
        logger.info('a line that waits', { index });
      }
      // One line went to the stream; about 1000 bytes wait; the rest is dropped.
      assert.ok(stream.writableLength < 200);
      assert.ok(writer.dropped.lines > 80);
      assert.ok(writer.dropped.lines < 100);
      assert.ok(writer.dropped.bytes > 80 * 50);
      assert.equal(warn.mock.calls.length, 1);
      assert.ok(String(warn.mock.calls[0]?.[0]).includes('dropped'));
    } finally {
      warn.mockRestore();
    }
  });

  test('[log-t58] the backlog is written in order once the stream drains', async () => {
    const { stream, chunks, release } = gated();
    logger.setFormat('json');
    const writer = StdoutWriterProvider.create().stdout({ stream, isBuffered: false }).attach();
    for (let index = 0; index < 20; index += 1) {
      logger.info('line', { index });
    }
    assert.equal(chunks.length, 1);
    // flush listens to 'drain' before the writer's own listener of a later round does.
    const flushed = logger.flush();
    for (let round = 0; round < 10 && chunks.join('').split('\n').length <= 20; round += 1) {
      release();
      await new Promise((r) => setImmediate(r));
    }
    release();
    await flushed;
    const indexes = chunks
      .join('')
      .trim()
      .split('\n')
      .map((l) => (JSON.parse(l) as { fields: { index: number } }).fields.index);
    testMatch.same(
      indexes,
      Array.from({ length: 20 }, (_, index) => index),
    );
    testMatch.same(writer.dropped, { lines: 0, bytes: 0 });
  });

  test('[log-t59] writers created again and again add one error listener to a stream', () => {
    const { stream } = collector();
    const before = stream.listenerCount('error');
    const stdoutBefore = process.stdout.listenerCount('error');
    for (let index = 0; index < 20; index += 1) {
      logger.$testReset();
      StdoutWriterProvider.create().stdout({ stream }).attach();
      logger.$testReset();
      StdoutWriterProvider.create().attach();
    }
    assert.equal(stream.listenerCount('error'), before + 1);
    assert.ok(process.stdout.listenerCount('error') <= stdoutBefore + 1);
  });

  test('[log-t60] drops are reported at most once a minute, with the count since the last report', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const writer = StdoutWriterProvider.create()
        .stdout({ stream: stuck(), isBuffered: false, maxBacklogBytes: 10 })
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

  test('[log-t61] LOG_STDOUT_MAX_BACKLOG_BYTES sets the backlog limit; the option wins', () => {
    config.load({ sources: [testTool.source({ LOG_STDOUT_MAX_BACKLOG_BYTES: '10' }, 'env')] });
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const fromConfig = StdoutWriterProvider.create()
        .stdout({ stream: stuck(), isBuffered: false })
        .attach();
      logger.info('first');
      logger.info('dropped');
      assert.equal(fromConfig.dropped.lines, 1);
      logger.$testReset();
      const fromOption = StdoutWriterProvider.create()
        .stdout({ stream: stuck(), isBuffered: false, maxBacklogBytes: 100_000 })
        .attach();
      logger.info('first');
      logger.info('kept');
      assert.equal(fromOption.dropped.lines, 0);
    } finally {
      warn.mockRestore();
    }
  });
  test('[log-t62] LOG_STDOUT_FLUSH_TIMEOUT_MS bounds a flush; the option wins; 0 waits for the stream', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settled = (promise: Promise<void>): { readonly isDone: boolean } => {
      const state = { isDone: false };
      void promise.then(() => {
        state.isDone = true;
      });
      return state;
    };
    try {
      config.load({ sources: [testTool.source({ LOG_STDOUT_FLUSH_TIMEOUT_MS: '50' }, 'env')] });
      StdoutWriterProvider.create().stdout({ stream: stuck() }).attach();
      logger.info('first');
      const fromConfig = settled(logger.flush());
      await vi.advanceTimersByTimeAsync(49);
      assert.equal(fromConfig.isDone, false);
      await vi.advanceTimersByTimeAsync(1);
      assert.equal(fromConfig.isDone, true);

      logger.$testReset();
      StdoutWriterProvider.create().stdout({ stream: stuck(), flushTimeoutMs: 20 }).attach();
      logger.info('first');
      const fromOption = settled(logger.flush());
      await vi.advanceTimersByTimeAsync(20);
      assert.equal(fromOption.isDone, true);

      logger.$testReset();
      const { stream, release } = gated();
      StdoutWriterProvider.create().stdout({ stream, flushTimeoutMs: 0 }).attach();
      logger.info('a line longer than the high water mark of the stream');
      const unbounded = settled(logger.flush());
      await vi.advanceTimersByTimeAsync(60_000);
      assert.equal(unbounded.isDone, false);
      release();
      await vi.waitFor(() => {
        assert.equal(unbounded.isDone, true);
      });
    } finally {
      vi.useRealTimers();
    }
  });
  test('[log-t63] a flush the stream answers leaves no timer and no background work behind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { stream, chunks, release } = gated();
      const writer = StdoutWriterProvider.create()
        .stdout({ stream, flushTimeoutMs: 1_000 })
        .attach();
      logger.info('a line longer than the high water mark of the stream');
      const flushed = writer.flush();
      assert.equal(vi.getTimerCount(), 1);
      release();
      await flushed;
      assert.equal(vi.getTimerCount(), 0);
      assert.equal(backgroundWork.pending, 0);
      assert.ok(chunks.join('').includes('a line longer than the high water mark'));
    } finally {
      vi.useRealTimers();
    }
  });
});
