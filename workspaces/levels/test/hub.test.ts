import { afterEach, describe, expect, it } from 'vitest';
import {
  config,
  Container,
  hub,
  Lifecycle,
  logger,
  Registry,
  systemInfo,
  type ConfigSource,
  type HookTransport,
} from '@leyyo/core';
import { logLevels } from '@leyyo/log-levels';

const source = (values: Record<string, string>): ConfigSource => ({
  name: 'test',
  keys: () => Object.keys(values),
  get: (key) => values[key],
});

/** A transport in memory: what was sent, what was asked, and the channels listened to. */
class FakeTransport implements HookTransport {
  readonly sent: { channel: string; data: object }[] = [];
  readonly asked: string[] = [];
  readonly handlers = new Map<string, (data: unknown) => Promise<void>>();
  readonly modes = new Map<string, string | undefined>();
  answer: unknown = undefined;

  send(channel: string, data: object): Promise<void> {
    this.sent.push({ channel, data });
    return Promise.resolve();
  }

  request<R>(channel: string): Promise<R> {
    this.asked.push(channel);
    return this.answer instanceof Error
      ? Promise.reject(this.answer)
      : Promise.resolve(this.answer as R);
  }

  consume(
    channel: string,
    handler: (data: unknown) => Promise<void>,
    options?: { mode?: 'shared' | 'broadcast' },
  ): Promise<() => Promise<void>> {
    this.handlers.set(channel, handler);
    this.modes.set(channel, options?.mode);
    return Promise.resolve(() => {
      this.handlers.delete(channel);
      return Promise.resolve();
    });
  }
}

const lifecycleOf = (): Lifecycle =>
  new Lifecycle({ container: new Container({ classes: [] }), registry: new Registry() });

// The logger area joins the hub once, when the rules are installed.
logLevels.install();

afterEach(async () => {
  await hub.stop();
  logLevels.resetLevels('ota');
  hub.$testReset();
});

describe('[3.1] the logger area of the hub', () => {
  it('[3.1.1] the logger area listens, takes its state, then declares its loggers', async () => {
    config.load({ sources: [source({})] });
    logger.named('test.hub.Orders').isEnabled('info');
    const transport = new FakeTransport();
    transport.answer = { version: 3, levels: { 'test.hub.Orders': 'debug' } };
    hub.use(transport);
    const lifecycle = lifecycleOf();
    await lifecycle.start();
    expect(transport.modes.get('logger.levels-changed')).toBe('broadcast');
    expect(transport.asked.filter((c) => c.startsWith('logger.'))).toEqual(['logger.levels']);
    expect(logLevels.match('test.hub.Orders')).toMatchObject({ level: 'debug', source: 'ota' });
    const declared = transport.sent.find((s) => s.channel === 'logger.declared')?.data as {
      loggers: string[];
      serviceVersion?: string;
    };
    expect(declared.loggers).toContain('test.hub.Orders');
    expect(declared.serviceVersion).toBe(systemInfo.version);
    // A change comes down: an older version and another service are skipped.
    const levelsChanged = transport.handlers.get('logger.levels-changed');
    await levelsChanged?.({ version: 2, levels: { 'test.hub.Orders': 'error' } });
    await levelsChanged?.({ version: 4, service: 'other', levels: { 'test.hub.Orders': 'error' } });
    expect(logLevels.match('test.hub.Orders').level).toBe('debug');
    await levelsChanged?.({
      version: 5,
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      levels: { 'test.hub.Orders': 'warn' },
    });
    expect(logLevels.match('test.hub.Orders').level).toBe('warn');
    await levelsChanged?.('not levels');
    await lifecycle.stop();
    expect(transport.handlers.size).toBe(0);
  });

  it('[3.1.2] with LOG_LEVELS_SHOULD_FETCH_ON_START off, or the hub down, the pod starts with its own levels', async () => {
    config.load({ sources: [source({ LOG_LEVELS_SHOULD_FETCH_ON_START: 'false' })] });
    const transport = new FakeTransport();
    hub.use(transport);
    const lifecycle = lifecycleOf();
    await lifecycle.start();
    expect(transport.asked.filter((c) => c.startsWith('logger.'))).toEqual([]);
    await lifecycle.stop();
    hub.$testReset();
    config.load({ sources: [source({})] });
    const down = new FakeTransport();
    down.answer = new Error('hub down');
    hub.use(down);
    const again = lifecycleOf();
    await again.start();
    expect(down.asked.filter((c) => c.startsWith('logger.'))).toEqual(['logger.levels']);
    expect(again.state).toBe('running');
    await again.stop();
  });
});
