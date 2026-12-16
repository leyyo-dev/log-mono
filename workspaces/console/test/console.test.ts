import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, type LogLine } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { ConsoleWriterProvider, type ConsoleTarget } from '@leyyo/log-console';

type Call = readonly [method: string, line: unknown];

/** A console that keeps what it is given, by method. */
function recorder(methods: readonly (keyof ConsoleTarget)[]): {
  target: ConsoleTarget;
  calls: Call[];
} {
  const calls: Call[] = [];
  const target: Record<string, (line: unknown) => void> = {};
  for (const method of methods) {
    target[method] = (line) => {
      calls.push([method, line]);
    };
  }
  return { target: target as unknown as ConsoleTarget, calls };
}

const ALL = ['log', 'error', 'warn', 'info', 'debug'] as const;

afterEach(() => {
  logger.$testReset();
});

describe('console writer', () => {
  test('[log-t88] each line goes to the method of its level, at once, as one line of JSON text', () => {
    const { target, calls } = recorder(ALL);
    logger.setFormat('json');
    const writer = ConsoleWriterProvider.create().console({ target }).attach();
    assert.equal(logger.writer, writer);
    logger.fatal('f');
    logger.error('e');
    logger.warn('w');
    logger.info('i', { n: 1 });
    // Lines below the general level, as a level per name would let through: never console.trace.
    for (const level of ['debug', 'trace'] as const) {
      const line: LogLine = {
        record: { level, time: new Date(), message: level },
        json: () => ({ message: level }),
        text: () => level,
      };
      writer.$leyyo.accept(line, 'json');
    }
    // Nothing is buffered: no flush is needed.
    testMatch.same(
      calls.map((c) => c[0]),
      ['error', 'error', 'warn', 'info', 'debug', 'debug'],
    );
    assert.equal(typeof calls[3]?.[1], 'string');
    testMatch.like(JSON.parse(String(calls[3]?.[1])), { message: 'i', fields: { n: 1 } });
  });

  test('[log-t89] a method the target lacks is log, and so is every line without the split', () => {
    const bare = recorder(['log', 'error']);
    logger.setFormat('text');
    ConsoleWriterProvider.create().console({ target: bare.target }).attach();
    logger.warn('careful');
    logger.error('broken');
    testMatch.same(
      bare.calls.map((c) => c[0]),
      ['log', 'error'],
    );
    assert.match(String(bare.calls[0]?.[1]), /careful/);
    logger.$testReset();
    const flat = recorder(ALL);
    logger.setFormat('text');
    ConsoleWriterProvider.create()
      .console({ target: flat.target, shouldSplitLevels: false })
      .writer({ textFormatter: (line) => `own ${line.record.message}` })
      .attach();
    logger.error('broken');
    testMatch.same(flat.calls, [['log', 'own broken']]);
  });

  test('[log-t90] JSON lines are handed over as objects when asked, text lines stay text', () => {
    const { target, calls } = recorder(ALL);
    logger.setFormat('json');
    ConsoleWriterProvider.create().console({ target, shouldPassObjects: true }).attach();
    logger.info('seen', { bikeId: 7 });
    testMatch.like(calls[0]?.[1], { message: 'seen', fields: { bikeId: 7 } });
    logger.$testReset();
    logger.setFormat('text');
    ConsoleWriterProvider.create().console({ target, shouldPassObjects: true }).attach();
    logger.info('plain');
    assert.equal(typeof calls[1]?.[1], 'string');
  });
});
