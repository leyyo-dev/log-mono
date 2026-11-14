import { afterEach, describe, expect, it } from 'vitest';
import { BaseError, logger } from '@leyyo/core';
import { logStack } from '@leyyo/log-stack';

afterEach(() => {
  logStack.$testReset();
  logger.$testReset();
});

describe('[1.1] stacks', () => {
  it('[1.1.1] are shortened: project, node_modules, scopes, dist and src, internal frames', () => {
    logStack.install();
    const lines = logger.$testCapture();
    logStack.addPrefix('/srv/app');
    logStack.addShortcut('m', 'mercedes');
    expect(() => logStack.addShortcut('m', 'other')).toThrow('#m already stands for @mercedes');
    expect(() => logStack.addShortcut('l', 'leyyo')).toThrow('other than leyyo');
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
    expect(lines[0]?.error?.stack).toBe(
      [
        'BaseError: boom',
        '    at OrderService.save (~/orders/service:42:7)',
        '    at handle ($/#m/api-service/orders/x:5:1)',
        '    at core ($/#_/core/handler/compile:9:2)',
        '    at Router.handle ($/express/lib/router/index.js:5:1)',
        '    at ~/main:3:1',
      ].join('\n'),
    );
    expect(logStack.legend()).toContain('$=node_modules, #m=@mercedes, #_=@leyyo');
    expect(logStack.legend()).toContain(`${process.cwd()}/`);
  });

  it('[1.1.2] compact and strip folders are set once', () => {
    logStack.setCompact(false);
    expect(() => logStack.setCompact(true)).toThrow(
      expect.objectContaining({ code: 'leyyo.log.stack.already-set' }) as Error,
    );
    logStack.setStripDirs(['lib']);
    expect(() => logStack.setStripDirs(['dist'])).toThrow(
      expect.objectContaining({ code: 'leyyo.log.stack.already-set' }) as Error,
    );
    expect(logStack.shorten('    at x (/a/node_modules/y/lib/z.js:1:1)')).toBe(
      '    at x (/a/node_modules/y/lib/z.js:1:1)',
    );
  });

  it('[1.1.3] bin and names that are not one folder are never strip folders', () => {
    expect(() => logStack.setStripDirs(['dist', 'bin'])).toThrow(
      expect.objectContaining({
        code: 'leyyo.log.stack.invalid-strip-dir',
        params: expect.objectContaining({ dirs: ['bin'] }) as unknown,
      }) as Error,
    );
    expect(() => logStack.setStripDirs(['a/b'])).toThrow(
      expect.objectContaining({ code: 'leyyo.log.stack.invalid-strip-dir' }) as Error,
    );
    expect(() => logStack.setStripDirs([''])).toThrow(
      expect.objectContaining({ code: 'leyyo.log.stack.invalid-strip-dir' }) as Error,
    );
    logStack.setStripDirs(['lib']);
  });
});
