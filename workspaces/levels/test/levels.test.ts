import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { logLevels, type LevelPatch, type OtaLevelPatch } from '@leyyo/log-levels';

beforeEach(() => {
  logLevels.install();
});

afterEach(() => {
  vi.useRealTimers();
  logLevels.$testReset();
  logger.$testReset();
});

describe('levels', () => {
  test('[log-t20] env, then code, then OTA; key by key, longest match first, null removes', () => {
    const lines = logger.$testCapture();
    config.load({
      sources: [
        testTool.source(
          { LOG_LEVEL: 'warn', LOG_LEVELS_RULES: 'test.log.*=debug;test.log.Quiet=error' },
          'env',
        ),
      ],
    });
    logger.info('root info');
    logger.named('test.log.Loud').debug('loud debug');
    logger.named('test.log.Quiet').warn('quiet warn');
    testMatch.same(
      lines.map((l) => l.message),
      ['loud debug'],
    );
    testMatch.same(logLevels.match('test.log.Quiet'), {
      level: 'error',
      matchedBy: 'test.log.Quiet',
      source: 'env',
    });
    testMatch.same(
      logLevels.setLevels({ 'test.log.Quiet': 'info', 'bad*key': 'info', x: 'verbose' as 'info' }),
      ['bad*key', 'x'],
    );
    assert.equal(logLevels.match('test.log.Quiet').source, 'code');
    logLevels.ota.setLevels(
      { '*': 'info', 'test.log.*': 'silent' },
      { actor: 'ops', reason: 't-1' },
    );
    testMatch.like(logLevels.match('test.log.Loud'), { level: 'silent', source: 'ota' });
    // The code rule on the exact name is longer than the OTA prefix.
    testMatch.like(logLevels.match('test.log.Quiet'), { level: 'info', source: 'code' });
    logLevels.ota.setLevels({ 'test.log.*': null }, { actor: 'ops' });
    testMatch.like(logLevels.match('test.log.Loud'), { level: 'debug', source: 'env' });
    const changed = lines.find((l) => l.message === 'log levels changed');
    testMatch.like(changed?.fields, { source: 'ota', actor: 'ops', reason: 't-1' });
    testMatch.same(lines.find((l) => l.message === 'invalid log level rules skipped')?.fields, {
      source: 'code',
      rejected: { 'bad*key': 'info', x: 'verbose' },
    });
    logLevels.resetLevels('ota').resetLevels('code');
    assert.equal(logLevels.match('test.log.Quiet').source, 'env');
  });

  test('[log-t21] the logger follows the rules; the general rule of the environment is the core level', () => {
    config.load({ sources: [testTool.source({ LOG_LEVEL: 'warn' }, 'env')] });
    assert.equal(logLevels.levelOf('test.log.Any'), undefined);
    assert.equal(logger.levelOf('test.log.Any'), 'warn');
    logLevels.setLevels({ 'test.log.*': 'debug' });
    assert.equal(logger.levelOf('test.log.Any'), 'debug');
    assert.equal(logger.named('test.log.Any').isEnabled('debug'), true);
    logLevels.resetLevels('code');
    assert.equal(logger.named('test.log.Any').isEnabled('debug'), false);
  });

  test('[log-t22] OTA PII keys only add or remove their own', () => {
    const lines = logger.$testCapture();
    config.load({ sources: [testTool.source({ LOG_PII_KEYS: 'iban' }, 'env')] });
    logLevels.ota.setPiiKeys({ plate: true, phone: true, iban: null, '': true }, { actor: 'ops' });
    logger.info('keys', { iban: 'TR00', plate: '34 AB 123', phone: '555', name: 'Ada' });
    testMatch.same(lines.find((l) => l.message === 'keys')?.fields, {
      iban: '[Redacted]',
      plate: '[Redacted]',
      // `phone` is a key of the core, which masks its value itself.
      phone: '***',
      name: 'Ada',
    });
    const sources = new Map(logger.piiKeys().map((k) => [k.key, k.source]));
    assert.equal(sources.get('plate'), 'rules');
    assert.equal(sources.get('phone'), 'builtin');
    testMatch.same(lines.find((l) => l.message === 'invalid PII keys skipped')?.fields, {
      rejected: [''],
    });
  });

  test('[log-t23] a general rule of LOG_LEVELS_RULES applies, like the one of the code', () => {
    config.load({
      sources: [testTool.source({ LOG_LEVEL: 'warn', LOG_LEVELS_RULES: '*=debug' }, 'env')],
    });
    testMatch.same(logLevels.match('test.log.Any'), {
      level: 'debug',
      matchedBy: '*',
      source: 'env',
    });
    assert.equal(logLevels.levelOf('test.log.Any'), 'debug');
    assert.equal(logger.named('test.log.Any').isEnabled('debug'), true);
  });

  test('[log-t24] invalid keys of LOG_LEVELS_RULES are warned about once, with the key', () => {
    const lines = logger.$testCapture();
    config.load({
      sources: [testTool.source({ LOG_LEVELS_RULES: 'bad*key=debug;test.log.*=debug' }, 'env')],
    });
    logLevels.levels();
    logLevels.setLevels({ 'test.other': 'info' });
    logLevels.levels();
    const warned = lines.filter((l) => l.message === 'invalid LOG_LEVELS_RULES keys skipped');
    testMatch.same(
      warned.map((l) => l.fields),
      [{ rejected: ['bad*key'] }],
    );
  });

  test('[log-t25] OTA never reaches the audit loggers; a change is written before it applies', () => {
    const lines = logger.$testCapture();
    config.load({ sources: [testTool.source({ LOG_LEVEL: 'info' }, 'env')] });
    logLevels.ota.setLevels(
      { '*': 'silent', 'leyyo.audit.*': 'silent' },
      { actor: 'hub', reason: 'r' },
    );
    assert.equal(logger.named('test.log.Any').isEnabled('error'), false);
    assert.equal(logger.named('leyyo.audit.hub').isEnabled('warn'), true);
    testMatch.like(logLevels.match('leyyo.audit.hub'), { level: 'info', source: 'env' });
    const first = lines.find((l) => l.message === 'log levels changed');
    testMatch.like(first, { level: 'warn', tags: ['audit'] });
    testMatch.like(first?.fields, { actor: 'hub', changes: { '*': 'silent' } });
    // Silenced, the next change is still written.
    logLevels.ota.setLevels({ '*': null }, { actor: 'hub' });
    assert.equal(lines.filter((l) => l.message === 'log levels changed').length, 2);
    // The environment and the code still decide for them.
    logLevels.setLevels({ 'leyyo.audit.*': 'error' });
    assert.equal(logger.named('leyyo.audit.hub').isEnabled('warn'), false);
  });

  test('[log-t26] OTA holds at most 1000 rules and PII keys of at most 256 characters', () => {
    const full = Object.fromEntries(
      Array.from({ length: 1000 }, (_, index) => [
        `test.ota.Logger${String(index)}`,
        'debug' as const,
      ]),
    );
    assert.deepEqual(logLevels.ota.setLevels(full, { actor: 'hub' }), []);
    const long = `test.${'x'.repeat(256)}`;
    // A new key past the limit and a key that is too long are rejected; a known key still changes.
    assert.deepEqual(
      logLevels.ota.setLevels(
        { 'test.ota.New': 'debug', 'test.ota.Logger0': 'trace', [long]: 'debug' },
        { actor: 'hub' },
      ),
      ['test.ota.New', long],
    );
    testMatch.like(logLevels.match('test.ota.Logger0'), { level: 'trace', source: 'ota' });
    // Removing a rule makes room for a new one in the same patch.
    assert.deepEqual(
      logLevels.ota.setLevels(
        { 'test.ota.Logger1': null, 'test.ota.New': 'debug' },
        { actor: 'hub' },
      ),
      [],
    );
    const keys = Object.fromEntries(
      Array.from({ length: 1000 }, (_, index) => [`key${String(index)}`, true as const]),
    );
    assert.deepEqual(logLevels.ota.setPiiKeys(keys, { actor: 'hub' }), []);
    assert.deepEqual(
      logLevels.ota.setPiiKeys(
        { extra: true, key0: true, ['k'.repeat(257)]: true },
        { actor: 'hub' },
      ),
      ['extra', 'k'.repeat(257)],
    );
    assert.equal(logLevels.piiKeys().length, 1000);
  });

  test('[log-t107] an OTA rule with an end goes by itself at that moment, whenever it was set; one without stays', () => {
    vi.useFakeTimers();
    const lines = logger.$testCapture();
    config.load({
      sources: [testTool.source({ LOG_LEVEL: 'info', LOG_LEVELS_RULES: 'test.log.*=warn' }, 'env')],
    });
    const start = Date.now();
    const expiresAt = start + 3 * 3_600_000;
    const patch = {
      'test.log.*': { level: 'debug', expiresAt },
      'test.log.Soon': { level: 'trace', expiresAt: start + 1_000 },
      'test.log.Kept': 'debug',
    } as const;
    assert.deepEqual(logLevels.ota.setLevels(patch, { actor: 'hub' }), []);
    const any = logger.named('test.log.Any');
    const soon = logger.named('test.log.Soon');
    assert.equal(any.isEnabled('debug'), true);
    testMatch.like(
      logLevels.levels().find((r) => r.key === 'test.log.*'),
      { source: 'ota', expiresAt },
    );
    vi.advanceTimersByTime(1_000);
    assert.equal(soon.isEnabled('trace'), false);
    assert.equal(soon.isEnabled('debug'), true);
    // The state taken again two hours later: the end does not move, and the ended rule stays away.
    vi.advanceTimersByTime(2 * 3_600_000);
    logLevels.resetLevels('ota').ota.setLevels(patch, { actor: 'hub' });
    assert.equal(logLevels.match('test.log.Soon').matchedBy, 'test.log.*');
    vi.setSystemTime(expiresAt - 1);
    assert.equal(any.isEnabled('debug'), true);
    vi.advanceTimersByTime(3_600_000);
    assert.equal(any.isEnabled('info'), false);
    testMatch.like(logLevels.match('test.log.Any'), { level: 'warn', source: 'env' });
    assert.equal(logger.named('test.log.Kept').isEnabled('debug'), true);
    testMatch.same(
      lines.filter((l) => l.message === 'log levels ended').map((l) => l.fields?.['keys']),
      [['test.log.Soon'], ['test.log.*']],
    );
    assert.equal(vi.getTimerCount(), 0);
  });

  test('[log-t108] the end of a rule can be moved or taken away, a past one removes the rule, a wrong one is rejected', () => {
    vi.useFakeTimers();
    const set = (patch: Record<string, unknown>): readonly string[] =>
      logLevels.ota.setLevels(patch as OtaLevelPatch, { actor: 'hub' });
    const now = Date.now();
    set({
      'test.a': { level: 'debug', expiresAt: now + 100 },
      'test.b': { level: 'debug', expiresAt: now + 100 },
      'test.c': 'debug',
    });
    set({
      'test.a': 'debug',
      'test.b': { level: 'debug', expiresAt: now + 5_000 },
      'test.c': { level: 'trace', expiresAt: now - 1 },
    });
    assert.notEqual(logLevels.match('test.c').source, 'ota');
    vi.advanceTimersByTime(1_000);
    assert.equal(logLevels.match('test.b').source, 'ota');
    vi.advanceTimersByTime(4_000);
    assert.notEqual(logLevels.match('test.b').source, 'ota');
    assert.equal(logLevels.match('test.a').source, 'ota');
    assert.deepEqual(
      set({
        'test.d': { level: 'debug' },
        'test.e': { level: 'loud', expiresAt: now + 9_000 },
        'test.f': { level: 'debug', expiresAt: '2027-01-01' },
        'test.g': { level: 'debug', expiresAt: Number.POSITIVE_INFINITY },
        'test.h': undefined,
      }),
      ['test.d', 'test.e', 'test.f', 'test.g', 'test.h'],
    );
    // The code has no rule that ends by itself.
    const ending = { 'test.code': { level: 'debug', expiresAt: now + 90_000 } };
    assert.deepEqual(logLevels.setLevels(ending as unknown as LevelPatch), ['test.code']);
    // A rule that has ended makes room, also before its timer runs.
    logLevels.resetLevels('ota');
    const from = Date.now();
    set(
      Object.fromEntries(
        Array.from({ length: 1000 }, (_v, index) => [
          `test.n${String(index)}`,
          { level: 'debug', expiresAt: from + 50 },
        ]),
      ),
    );
    vi.setSystemTime(from + 60);
    assert.deepEqual(set({ 'test.new': 'debug' }), []);
  });
});
