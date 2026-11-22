import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { BaseError, logger } from '@leyyo/core';
import { logStack } from '@leyyo/log-stack';

afterEach(() => {
  logStack.$testReset();
  logger.$testReset();
});

describe('stacks', () => {
  test('[log-t43] are shortened: project, node_modules, scopes, dist and src, internal frames', () => {
    logStack.install();
    const lines = logger.$testCapture();
    logStack.addPrefix('/srv/app');
    logStack.addShortcut('m', 'mercedes');
    assert.throws(() => logStack.addShortcut('m', 'other'), {
      message: /#m already stands for @mercedes/,
    });
    assert.throws(() => logStack.addShortcut('l', 'leyyo'), { message: /other than leyyo/ });
    const error = new BaseError('boom');
    error.stack = [
      'BaseError: boom',
      '    at OrderService.save (file:///srv/app/dist/orders/service.js:42:7)',
      '    at handle (/srv/app/node_modules/@mercedes/api-service/dist/orders/x.js:5:1)',
      '    at core (/srv/app/node_modules/@leyyo/core/dist/handler/compile.js:9:2)',
      '    at Router.handle (/srv/app/node_modules/express/lib/router/index.js:5:1)',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
      '    at /srv/app/src/main.ts:3:1',
    ].join('\n');
    logger.error('failed', error);
    assert.equal(
      lines[0]?.error?.stack,
      [
        'BaseError: boom',
        '    at OrderService.save (~/orders/service:42:7)',
        '    at handle ($/#m/api-service/orders/x:5:1)',
        '    at core ($/#_/core/handler/compile:9:2)',
        '    at Router.handle ($/express/lib/router/index.js:5:1)',
        '    at ~/main:3:1',
      ].join('\n'),
    );
    assert.ok(logStack.legend().includes('$=node_modules, #m=@mercedes, #_=@leyyo'));
    assert.ok(logStack.legend().includes(`${process.cwd()}/`));
  });

  test('[log-t44] compact and strip folders are set once', () => {
    logStack.setCompact(false);
    assert.throws(
      () => logStack.setCompact(true),
      testMatch.error({ code: 'leyyo.log.stack.already-set' }),
    );
    logStack.setStripDirs(['lib']);
    assert.throws(
      () => logStack.setStripDirs(['dist']),
      testMatch.error({ code: 'leyyo.log.stack.already-set' }),
    );
    assert.equal(
      logStack.shorten('    at x (/a/node_modules/y/lib/z.js:1:1)'),
      '    at x (/a/node_modules/y/lib/z.js:1:1)',
    );
  });

  test('[log-t45] bin and names that are not one folder are never strip folders', () => {
    assert.throws(
      () => logStack.setStripDirs(['dist', 'bin']),
      testMatch.error({
        code: 'leyyo.log.stack.invalid-strip-dir',
        params: { dirs: ['bin'] },
      }),
    );
    assert.throws(
      () => logStack.setStripDirs(['a/b']),
      testMatch.error({ code: 'leyyo.log.stack.invalid-strip-dir' }),
    );
    assert.throws(
      () => logStack.setStripDirs(['']),
      testMatch.error({ code: 'leyyo.log.stack.invalid-strip-dir' }),
    );
    logStack.setStripDirs(['lib']);
  });

  test('[log-t46] a long line with many parentheses is shortened in linear time', () => {
    const line = `    at ${'('.repeat(64_000)}x`;
    const startedAt = performance.now();
    assert.equal(logStack.shorten(line), line);
    assert.equal(
      logStack.shorten(`    at ${'a ('.repeat(20_000)}`),
      `    at ${'a ('.repeat(20_000)}`,
    );
    // Quadratic matching took over a second for 32 000 characters; linear takes a few ms.
    assert.ok(performance.now() - startedAt < 200, 'shortening took too long');
    assert.equal(
      logStack.shorten('    at x (y) (/a/node_modules/y/lib/z.js:1:1)'),
      '    at x (y) (/a/$/y/lib/z.js:1:1)',
    );
  });
});
