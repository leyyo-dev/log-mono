import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { packageGuard, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import '@leyyo/log-console';

describe('one copy per process', () => {
  test('[log-t86] the key is set on globalThis under the shared symbol', () => {
    assert.equal(
      (globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/log-console/registry')],
      true,
    );
    assert.equal(packageGuard.has('@leyyo/log-console'), true);
  });

  test('[log-t87] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    const error = await testTool.rejectionOf(import('@leyyo/log-console'));
    assert.equal((error as DeveloperError).code, 'leyyo.core.package.duplicate');
    assert.equal((error as DeveloperError).params['packageName'], '@leyyo/log-console');
  });
});
