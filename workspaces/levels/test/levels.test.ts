import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config, logger } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { logLevels } from '@leyyo/log-levels';

beforeEach(() => {
  logLevels.install();
});

afterEach(() => {
  logLevels.$testReset();
  logger.$testReset();
});

describe('[1.1] levels', () => {
  it('[1.1.1] env, then code, then OTA; key by key, longest match first, null removes', () => {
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
    expect(lines.map((l) => l.message)).toEqual(['loud debug']);
    expect(logLevels.match('test.log.Quiet')).toEqual({
      level: 'error',
      matchedBy: 'test.log.Quiet',
      source: 'env',
    });
    expect(
      logLevels.setLevels({ 'test.log.Quiet': 'info', 'bad*key': 'info', x: 'verbose' as 'info' }),
    ).toEqual(['bad*key', 'x']);
    expect(logLevels.match('test.log.Quiet').source).toBe('code');
    logLevels.ota.setLevels(
      { '*': 'info', 'test.log.*': 'silent' },
      { actor: 'ops', reason: 't-1' },
    );
    expect(logLevels.match('test.log.Loud')).toMatchObject({ level: 'silent', source: 'ota' });
    // The code rule on the exact name is longer than the OTA prefix.
    expect(logLevels.match('test.log.Quiet')).toMatchObject({ level: 'info', source: 'code' });
    logLevels.ota.setLevels({ 'test.log.*': null }, { actor: 'ops' });
    expect(logLevels.match('test.log.Loud')).toMatchObject({ level: 'debug', source: 'env' });
    const changed = lines.find((l) => l.message === 'log levels changed');
    expect(changed?.fields).toMatchObject({ source: 'ota', actor: 'ops', reason: 't-1' });
    expect(lines.find((l) => l.message === 'invalid log level rules skipped')?.fields).toEqual({
      source: 'code',
      rejected: { 'bad*key': 'info', x: 'verbose' },
    });
    logLevels.resetLevels('ota').resetLevels('code');
    expect(logLevels.match('test.log.Quiet').source).toBe('env');
  });

  it('[1.1.2] the logger follows the rules; the general rule of the environment is the core level', () => {
    config.load({ sources: [testTool.source({ LOG_LEVEL: 'warn' }, 'env')] });
    expect(logLevels.levelOf('test.log.Any')).toBeUndefined();
    expect(logger.levelOf('test.log.Any')).toBe('warn');
    logLevels.setLevels({ 'test.log.*': 'debug' });
    expect(logger.levelOf('test.log.Any')).toBe('debug');
    expect(logger.named('test.log.Any').isEnabled('debug')).toBe(true);
    logLevels.resetLevels('code');
    expect(logger.named('test.log.Any').isEnabled('debug')).toBe(false);
  });

  it('[1.1.3] OTA PII keys only add or remove their own', () => {
    const lines = logger.$testCapture();
    config.load({ sources: [testTool.source({ LOG_PII_KEYS: 'iban' }, 'env')] });
    logLevels.ota.setPiiKeys({ phone: true, iban: null, '': true }, { actor: 'ops' });
    logger.info('keys', { iban: 'TR00', phone: '555', name: 'Ada' });
    expect(lines.find((l) => l.message === 'keys')?.fields).toEqual({
      iban: '[Redacted]',
      phone: '[Redacted]',
      name: 'Ada',
    });
    expect(new Map(logger.piiKeys().map((k) => [k.key, k.source])).get('phone')).toBe('rules');
    expect(lines.find((l) => l.message === 'invalid PII keys skipped')?.fields).toEqual({
      rejected: [''],
    });
  });

  it('[1.1.4] a general rule of LOG_LEVELS_RULES applies, like the one of the code', () => {
    config.load({
      sources: [testTool.source({ LOG_LEVEL: 'warn', LOG_LEVELS_RULES: '*=debug' }, 'env')],
    });
    expect(logLevels.match('test.log.Any')).toEqual({
      level: 'debug',
      matchedBy: '*',
      source: 'env',
    });
    expect(logLevels.levelOf('test.log.Any')).toBe('debug');
    expect(logger.named('test.log.Any').isEnabled('debug')).toBe(true);
  });

  it('[1.1.5] invalid keys of LOG_LEVELS_RULES are warned about once, with the key', () => {
    const lines = logger.$testCapture();
    config.load({
      sources: [testTool.source({ LOG_LEVELS_RULES: 'bad*key=debug;test.log.*=debug' }, 'env')],
    });
    logLevels.levels();
    logLevels.setLevels({ 'test.other': 'info' });
    logLevels.levels();
    const warned = lines.filter((l) => l.message === 'invalid LOG_LEVELS_RULES keys skipped');
    expect(warned.map((l) => l.fields)).toEqual([{ rejected: ['bad*key'] }]);
  });

  it('[1.1.6] OTA never reaches the audit loggers; a change is written before it applies', () => {
    const lines = logger.$testCapture();
    config.load({ sources: [testTool.source({ LOG_LEVEL: 'info' }, 'env')] });
    logLevels.ota.setLevels(
      { '*': 'silent', 'leyyo.audit.*': 'silent' },
      { actor: 'hub', reason: 'r' },
    );
    expect(logger.named('test.log.Any').isEnabled('error')).toBe(false);
    expect(logger.named('leyyo.audit.hub').isEnabled('warn')).toBe(true);
    expect(logLevels.match('leyyo.audit.hub')).toMatchObject({ level: 'info', source: 'env' });
    const first = lines.find((l) => l.message === 'log levels changed');
    expect(first).toMatchObject({ level: 'warn', tags: ['audit'] });
    expect(first?.fields).toMatchObject({ actor: 'hub', changes: { '*': 'silent' } });
    // Silenced, the next change is still written.
    logLevels.ota.setLevels({ '*': null }, { actor: 'hub' });
    expect(lines.filter((l) => l.message === 'log levels changed')).toHaveLength(2);
    // The environment and the code still decide for them.
    logLevels.setLevels({ 'leyyo.audit.*': 'error' });
    expect(logger.named('leyyo.audit.hub').isEnabled('warn')).toBe(false);
  });
});
