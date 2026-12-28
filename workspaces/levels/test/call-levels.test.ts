import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, config, defineAslRules, logger, propagation } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { logLevels, MAX_CALL_RULE_TTL_MS } from '@leyyo/log-levels';

class TestUser {
  id = '';
}

const ctx = defineAslRules<{ tenant: string; user: TestUser; email: string; apiKey: string }>(
  'test.log.CallCtx',
  {
    tenant: 'leyyo.core.PlainText',
    user: { type: TestUser },
    email: { type: 'leyyo.core.PlainText', pii: true },
    apiKey: { type: 'leyyo.core.PlainText', secret: true },
  },
);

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

  test('[log-t74] sample holds a rule for part of the calls, rolled where the call enters and carried in baggage', () => {
    const lines = logger.$testCapture();
    const rejected = logLevels.setCallLevels([
      { when: { tenant: '42' }, level: 'debug', ttlMs: 60_000, sample: 0.5 },
      { when: { tenant: '42' }, level: 'trace', ttlMs: 60_000, sample: 0 },
      { when: { tenant: '42' }, level: 'debug', ttlMs: 60_000, sample: 1.5 },
      { when: { tenant: '42' }, level: 'debug', ttlMs: 60_000, sample: '0.5' as unknown as number },
    ]);
    testMatch.same(
      rejected.map((r) => `${String(r.index)} ${r.reason}`),
      ['2 sample is a number from 0 to 1', '3 sample is a number from 0 to 1'],
    );
    testMatch.like(logLevels.callLevels(), [{ sample: 0.5 }, { sample: 0 }]);
    const log = logger.named('test.log.Sample');
    /** A call that came with the given baggage; returns the baggage it sends on. */
    const call = (baggage: string | undefined, message: string): string | undefined => {
      let sent: string | undefined;
      asl.run('http', () => {
        if (baggage !== undefined) {
          propagation.fromHeaders({ baggage });
        }
        ctx.set('tenant', '42');
        log.debug(message);
        log.trace(`${message} trace`);
        const headers: Record<string, string> = {};
        propagation.toHeaders(headers);
        sent = headers['baggage'];
      });
      return sent;
    };
    const key = 'leyyo.log.Call.levelRoll';
    assert.equal(call(`${key}=%220042%22`, 'roll 42'), `${key}=%220042%22`);
    assert.equal(call(`${key}=%229000%22`, 'roll 9000'), `${key}=%229000%22`);
    // No roll, or one that is no roll: this service is where the call enters, it rolls.
    for (const baggage of [undefined, `${key}=%22abc%22`]) {
      const sent = call(baggage, 'rolled here') ?? '';
      const roll = Number(/%22(\d{4})%22/.exec(sent)?.[1]);
      assert.ok(Number.isInteger(roll) && roll >= 0 && roll < 10_000, sent);
    }
    const seen = lines.filter((l) => l.logger === 'test.log.Sample').map((l) => l.message);
    assert.ok(seen.includes('roll 42'));
    assert.ok(!seen.includes('roll 9000'));
    assert.ok(!seen.some((m) => m.endsWith('trace')));
  });

  test('[log-t79] a call that logs nothing rolls before it leaves, when a sampled rule is loaded', () => {
    const key = 'leyyo.log.Call.levelRoll';
    const send = (): string => {
      const headers: Record<string, string> = {};
      asl.run('http', () => {
        propagation.toHeaders(headers);
      });
      return headers['baggage'] ?? '';
    };
    // No sampled rule: nothing to roll for.
    logLevels.setCallLevels([{ when: { tenant: '42' }, level: 'debug', ttlMs: 60_000 }]);
    assert.ok(!send().includes(key));
    logLevels.setCallLevels([
      { when: { tenant: '42' }, level: 'debug', ttlMs: 60_000, sample: 0.5 },
    ]);
    const roll = Number(new RegExp(`${key}=%22(\\d{4})%22`).exec(send())?.[1]);
    assert.ok(Number.isInteger(roll) && roll >= 0 && roll < 10_000);
  });

  test('[log-t80] a roll the call came with is sent on as it is', () => {
    const key = 'leyyo.log.Call.levelRoll';
    logLevels.setCallLevels([
      { when: { tenant: '42' }, level: 'debug', ttlMs: 60_000, sample: 0.5 },
    ]);
    const headers: Record<string, string> = {};
    asl.run('http', () => {
      propagation.fromHeaders({ baggage: `${key}=%220042%22` });
      propagation.toHeaders(headers);
    });
    assert.equal(headers['baggage'], `${key}=%220042%22`);
  });

  test('[log-t75] LOG_LEVELS_CALL takes a sample after the level', () => {
    config.load({
      sources: [
        testTool.source(
          { LOG_LEVEL: 'info', LOG_LEVELS_CALL: 'tenant:42=debug@0.25;tenant:43=debug@x' },
          'env',
        ),
      ],
    });
    testMatch.same(logLevels.callLevels(), [
      { when: { tenant: ['42'] }, level: 'debug', source: 'env', sample: 0.25 },
    ]);
  });

  test('[log-t76] a secret field cannot be the condition of a call rule', () => {
    const rejected = logLevels.setCallLevels([
      { when: { apiKey: 'k-1' }, level: 'debug', ttlMs: 60_000 },
    ]);
    testMatch.same(rejected, [
      { index: 0, reason: 'apiKey is a secret and cannot be a condition' },
    ]);
    assert.equal(logLevels.callLevels().length, 0);
  });

  test('[log-t104] a rule with a logger pattern reaches only the loggers it names; overlapping rules give the most verbose', () => {
    const lines = logger.$testCapture();
    const rule = { when: { tenant: '42' }, ttlMs: 60_000 };
    const rejected = logLevels.setCallLevels([
      { ...rule, logger: 'test.log.shop.*', level: 'debug' },
      { ...rule, logger: 'test.log.shop.orders.*', level: 'trace' },
      // Longer, yet less verbose: a call rule only ever raises.
      { ...rule, logger: 'test.log.shop.orders.Quiet', level: 'debug' },
      { ...rule, logger: 'test.log.Exact', level: 'debug' },
      { ...rule, logger: 'leyyo.audit.*', level: 'trace' },
    ]);
    assert.equal(rejected.length, 0);
    const names = [
      'test.log.shop',
      'test.log.shop.Cart',
      'test.log.shop.orders.Order',
      'test.log.shop.orders.Quiet',
      // Whole parts only.
      'test.log.shopping.Cart',
      'test.log.Exact',
      'test.log.Exactly',
      'test.log.Exact.Below',
      'leyyo.audit.Test',
    ];
    const write = (): void => {
      for (const name of names) {
        logger.named(name).debug('debug');
        logger.named(name).trace('trace');
      }
    };
    inCall({ tenant: '42' }, write);
    inCall({ tenant: '43' }, write);
    write();
    testMatch.same(
      lines.map((l) => `${l.logger ?? ''} ${l.message}`),
      [
        'test.log.shop debug',
        'test.log.shop.Cart debug',
        'test.log.shop.orders.Order debug',
        'test.log.shop.orders.Order trace',
        'test.log.shop.orders.Quiet debug',
        'test.log.shop.orders.Quiet trace',
        'test.log.Exact debug',
      ],
    );
  });

  test('[log-t105] a rule for some loggers and one for all hold together, end by their own ttl, and `*` is every logger', () => {
    vi.useFakeTimers();
    const lines = logger.$testCapture();
    logLevels.ota.setCallLevels(
      [
        { when: { tenant: '42' }, logger: 'test.log.A', level: 'trace', ttlMs: 1_000 },
        { when: { tenant: '42' }, logger: '*', level: 'debug', ttlMs: 5_000 },
      ],
      { actor: 'ops' },
    );
    testMatch.like(logLevels.callLevels(), [{ logger: 'test.log.A', level: 'trace' }, {}]);
    assert.equal(logLevels.callLevels()[1]?.logger, undefined);
    testMatch.like(lines.find((l) => l.message === 'log call levels changed')?.fields, {
      rules: [{ logger: 'test.log.A' }, {}],
    });
    const write = (message: string): void => {
      inCall({ tenant: '42' }, () => {
        logger.named('test.log.A').trace(`A ${message}`);
        logger.named('test.log.B').trace(`B ${message} trace`);
        logger.named('test.log.B').debug(`B ${message}`);
      });
    };
    write('first');
    vi.advanceTimersByTime(1_001);
    write('later');
    testMatch.same(
      lines.filter((l) => l.logger?.startsWith('test.log.')).map((l) => l.message),
      ['A first', 'B first', 'B later'],
    );
  });

  test('[log-t106] LOG_LEVELS_CALL takes a logger after the level and the sample; a wrong pattern is refused', () => {
    config.load({
      sources: [
        testTool.source(
          {
            LOG_LEVEL: 'info',
            LOG_LEVELS_CALL:
              'tenant:42=debug/test.log.shop.*;tenant:43=trace@0.25/test.log.A;tenant:44=debug/;tenant:45=debug/a*b',
          },
          'env',
        ),
      ],
    });
    testMatch.same(logLevels.callLevels(), [
      { when: { tenant: ['42'] }, logger: 'test.log.shop.*', level: 'debug', source: 'env' },
      {
        when: { tenant: ['43'] },
        logger: 'test.log.A',
        level: 'trace',
        source: 'env',
        sample: 0.25,
      },
    ]);
    const rule = { when: { tenant: '1' }, level: 'debug', ttlMs: 1_000 } as const;
    const rejected = logLevels.setCallLevels([
      { ...rule, logger: 'x'.repeat(257) },
      { ...rule, logger: 7 as unknown as string },
      { ...rule, logger: 'two words' },
    ]);
    testMatch.same(
      rejected.map((r) => r.reason),
      Array.from(
        { length: 3 },
        () => 'logger is a name or a prefix ending with .*, at most 256 characters',
      ),
    );
  });
});
