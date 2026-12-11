import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, config, defineAslRules, logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { logLevels, MAX_CALL_RULE_TTL_MS } from '@leyyo/log-levels';

class TestUser {
  id = '';
}

const ctx = defineAslRules<{ tenant: string; user: TestUser; email: string }>('test.log.CallCtx', {
  tenant: 'leyyo.core.PlainText',
  user: { type: TestUser },
  email: { type: 'leyyo.core.PlainText', pii: true },
});

beforeEach(() => {
  logLevels.install();
  config.load({ sources: [testTool.source({ LOG_LEVEL: 'info' }, 'env')] });
});

afterEach(() => {
  vi.useRealTimers();
  logLevels.$testReset();
  logger.$testReset();
});

/** Runs `work` in a call whose context has the given tenant and user id. */
function inCall(
  values: { tenant?: string; userId?: string; email?: string },
  work: () => void,
): void {
  asl.run('http', () => {
    if (values.tenant !== undefined) {
      ctx.set('tenant', values.tenant);
    }
    if (values.userId !== undefined) {
      ctx.set('user', Object.assign(new TestUser(), { id: values.userId }));
    }
    if (values.email !== undefined) {
      ctx.set('email', values.email);
    }
    work();
  });
}

describe('levels per call', () => {
  test('[log-t70] a call whose context matches gets the level in every logger, only more verbose, never the audit loggers', () => {
    const lines = logger.$testCapture();
    const rejected = logLevels.setCallLevels([
      { when: { tenant: '42' }, level: 'debug', ttlMs: 60_000 },
      { when: { 'user.id': ['7', '8'], tenant: '42' }, level: 'trace', ttlMs: 60_000 },
      { when: { tenant: '42' }, level: 'error', ttlMs: 60_000 },
    ]);
    assert.equal(rejected.length, 0);
    const log = logger.named('test.log.Orders');
    inCall({ tenant: '42' }, () => {
      log.debug('tenant 42 debug');
      log.trace('tenant 42 trace');
      log.info('tenant 42 info');
      logger.named('leyyo.audit.Test').debug('audit debug');
    });
    inCall({ tenant: '42', userId: '8' }, () => {
      log.trace('user 8 trace');
    });
    inCall({ tenant: '43' }, () => {
      log.debug('tenant 43 debug');
    });
    log.debug('outside a call');
    testMatch.same(
      lines.map((l) => l.message),
      ['tenant 42 debug', 'tenant 42 info', 'user 8 trace'],
    );
  });

  test('[log-t71] LOG_LEVELS_CALL gives rules of the environment; a field set later in the call still counts', () => {
    const lines = logger.$testCapture();
    config.load({
      sources: [
        testTool.source({ LOG_LEVEL: 'info', LOG_LEVELS_CALL: 'tenant:42|44=debug;nope' }, 'env'),
      ],
    });
    const log = logger.named('test.log.Env');
    asl.run('http', () => {
      log.debug('before the tenant is known');
      ctx.set('tenant', '44');
      log.debug('after it');
    });
    testMatch.same(
      lines.filter((l) => l.logger === 'test.log.Env').map((l) => l.message),
      ['after it'],
    );
    testMatch.like(logLevels.callLevels(), [
      { when: { tenant: ['42', '44'] }, level: 'debug', source: 'env' },
    ]);
  });

  test('[log-t72] OTA rules need a ttl, end with it, are audited first with pii values hashed, and count in the limit', () => {
    vi.useFakeTimers();
    const lines = logger.$testCapture();
    const rejected = logLevels.ota.setCallLevels(
      [
        { when: { email: 'ann@mail.example' }, level: 'debug', ttlMs: 1_000 },
        { when: { tenant: '42' }, level: 'debug', ttlMs: MAX_CALL_RULE_TTL_MS + 1 },
        { when: { nothing: '1' }, level: 'debug', ttlMs: 1_000 },
        { when: { tenant: '42' }, level: 'loud' as 'debug', ttlMs: 1_000 },
      ],
      { actor: 'ops', reason: 'ticket 9' },
    );
    testMatch.same(
      rejected.map((r) => r.index),
      [1, 2, 3],
    );
    const audit = lines.find((l) => l.message === 'log call levels changed');
    assert.equal(audit?.logger, 'leyyo.audit.LogLevels');
    const text = JSON.stringify(audit.fields);
    assert.ok(!text.includes('ann@mail.example'));
    assert.match(JSON.stringify(logLevels.callLevels()), /sha256:[0-9a-f]{64}/);
    const log = logger.named('test.log.Ota');
    inCall({ email: 'ann@mail.example' }, () => {
      log.debug('ann debug');
    });
    vi.advanceTimersByTime(1_001);
    inCall({ email: 'ann@mail.example' }, () => {
      log.debug('ann debug after the end');
    });
    assert.deepEqual(
      lines.filter((l) => l.logger === 'test.log.Ota').map((l) => l.message),
      ['ann debug'],
    );
    assert.equal(logLevels.callLevels().length, 0);
    // The name rules of OTA and its call rules share the limit of 1000.
    const many = Object.fromEntries(
      Array.from({ length: 1000 }, (_v, index) => [`test.log.N${String(index)}`, 'debug' as const]),
    );
    logLevels.ota.setLevels(many, { actor: 'ops' });
    const full = logLevels.ota.setCallLevels(
      [{ when: { tenant: '1' }, level: 'debug', ttlMs: 1_000 }],
      {
        actor: 'ops',
      },
    );
    assert.equal(full.length, 1);
  });

  test('[log-t73] resetLevels drops the call rules of its layer only', () => {
    logLevels.setCallLevels([{ when: { tenant: '1' }, level: 'debug', ttlMs: 60_000 }]);
    logLevels.ota.setCallLevels([{ when: { tenant: '2' }, level: 'trace', ttlMs: 60_000 }], {
      actor: 'ops',
    });
    logLevels.resetLevels('code');
    testMatch.same(
      logLevels.callLevels().map((r) => r.source),
      ['ota'],
    );
  });
});
