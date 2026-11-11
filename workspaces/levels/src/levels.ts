import {
  config,
  hub,
  logger,
  LogConfig,
  LogLevelItems,
  systemInfo,
  type LogLevel,
  type LogRules,
} from '@leyyo/core';
import { LogLevelsConfig } from './config.ts';

/** Where a level rule comes from; later ones win: default < env < code < OTA. */
export type LevelSource = 'default' | 'env' | 'code' | 'ota';

/** One level rule, e.g. `com.acme.orders.*` → `debug` from OTA. */
export interface LevelRule {
  /** `*`, a name, or a prefix ending with `.*`. */
  readonly key: string;
  readonly level: LogLevel;
  readonly source: LevelSource;
}

/** The level a logger name gets, and the rule it comes from. */
export interface LevelMatch {
  readonly level: LogLevel;
  /** The key of the rule; `*` for the general level. */
  readonly matchedBy: string;
  readonly source: LevelSource;
}

/** A level patch: a level sets a rule, `null` removes the rule of this layer. */
export type LevelPatch = Readonly<Record<string, LogLevel | null>>;

/** A PII key patch: `true` adds a key, `null` removes a key OTA added. */
export type PiiKeyPatch = Readonly<Record<string, true | null>>;

/** Who changes the levels through OTA, written to the log line of the change. */
export interface OtaChange {
  readonly actor: string;
  readonly reason?: string;
}

/** Changes made over the air: they win over the environment and the code. */
export interface LogLevelsOta {
  /**
   * Applies level rules key by key: a level sets the rule, `null` removes the OTA rule (the code
   * or environment rule applies again). Invalid keys or levels are skipped and logged; the change
   * itself is logged with its actor. Returns the rejected keys.
   */
  setLevels(patch: LevelPatch, change: OtaChange): readonly string[];
  /**
   * Adds PII keys (`true`) or removes keys OTA added before (`null`); keys of the environment,
   * the code or the built-in list cannot be removed, so OTA only widens the masking. Invalid
   * entries are skipped and logged; the change is logged with its actor. Returns the rejected
   * keys.
   */
  setPiiKeys(patch: PiiKeyPatch, change: OtaChange): readonly string[];
}

/**
 * Levels per logger name in layers (environment, code, OTA) and the levels the central
 * application sets through the hub. It fills `logger.useRules` of leyyo/core.
 */
export interface LogLevels extends LogRules {
  /** Changes made over the air. */
  readonly ota: LogLevelsOta;
  /**
   * Puts the rules behind the logger and joins the hub's `logger` area, once at startup.
   * @throws {DeveloperError} `leyyo.core.log.already-set` when the logger has rules.
   */
  install(): void;
  /**
   * Sets level rules in code, key by key (`*` for the general level, `prefix.*`, a name; `null`
   * removes a code rule); they win over the environment, OTA wins over them. Invalid keys or
   * levels are skipped and logged. Returns the rejected keys.
   */
  setLevels(patch: LevelPatch): readonly string[];
  /** Removes every rule of a layer; the layers below apply again. */
  resetLevels(layer: 'code' | 'ota'): this;
  /** The rules in effect, one per key, with the layer each comes from. */
  levels(): readonly LevelRule[];
  /** The level of a logger name and the rule it comes from. */
  match(name: string): LevelMatch;
  /** Back to no rules and no hub state. Only for tests. */
  $testReset(): void;
}

const LEVEL_KEY = /^(\*|[^*\s]+\.\*|[^*\s]+)$/;

/** The levels the central application sets: a change, or the whole state at start. */
interface LevelsData {
  /** The service it is for; every service without it. */
  readonly service?: string;
  /** Raised by the central application with every change; an older one is skipped. */
  readonly version: number;
  readonly levels: LevelPatch;
  readonly reason?: string;
}

class LogLevelsImpl implements LogLevels {
  private readonly _code = new Map<string, LogLevel>();
  private readonly _ota = new Map<string, LogLevel>();
  private readonly _otaPiiKeys = new Set<string>();
  private _version = 0;
  private _cache:
    | {
        version: number;
        general: LogConfig | undefined;
        own: LogLevelsConfig | undefined;
        rules: Map<string, LevelRule>;
      }
    | undefined;
  /** The version of the hub's levels applied last; -1 before any. */
  private _applied = -1;
  private _isOnHub = false;

  readonly ota: LogLevelsOta = {
    setLevels: (patch, change) => {
      const rejected = this._patch(this._ota, patch);
      this._logChange('ota', patch, rejected, change);
      return rejected;
    },
    setPiiKeys: (patch, change) => {
      const rejected: string[] = [];
      // OTA data comes from outside: the values are checked, whatever the type says.
      for (const [key, value] of Object.entries(patch as Readonly<Record<string, unknown>>)) {
        const name = key.trim().toLowerCase();
        if (name === '' || (value !== true && value !== null)) {
          rejected.push(key);
        } else if (value) {
          this._otaPiiKeys.add(name);
        } else {
          this._otaPiiKeys.delete(name);
        }
      }
      this._changed();
      const log = logger.named('leyyo.log.LogLevels');
      if (rejected.length > 0) {
        log.error('invalid PII keys skipped', { rejected });
      }
      log.info('log PII keys changed', {
        actor: change.actor,
        reason: change.reason,
        changes: Object.fromEntries(
          Object.entries(patch).filter(([key]) => !rejected.includes(key)),
        ),
      });
      return rejected;
    },
  };

  install(): void {
    logger.useRules(this);
    if (!this._isOnHub) {
      this._joinHub();
      this._isOnHub = true;
    }
  }

  levelOf(name: string): LogLevel | undefined {
    const rule = this._matchRule(name);
    // The general rule of the environment is the core's own `LOG_LEVEL`.
    return rule.key === '*' && rule.source !== 'code' && rule.source !== 'ota'
      ? undefined
      : rule.level;
  }

  piiKeys(): readonly string[] {
    return [...this._otaPiiKeys];
  }

  setLevels(patch: LevelPatch): readonly string[] {
    const rejected = this._patch(this._code, patch);
    if (rejected.length > 0) {
      this._logChange('code', patch, rejected, undefined);
    }
    return rejected;
  }

  resetLevels(layer: 'code' | 'ota'): this {
    (layer === 'code' ? this._code : this._ota).clear();
    this._changed();
    return this;
  }

  levels(): readonly LevelRule[] {
    return [...this._rules().values()];
  }

  match(name: string): LevelMatch {
    const rule = this._matchRule(name);
    return { level: rule.level, matchedBy: rule.key, source: rule.source };
  }

  $testReset(): void {
    this._code.clear();
    this._ota.clear();
    this._otaPiiKeys.clear();
    this._applied = -1;
    this._changed();
  }

  /** The rules of every layer, the later layer winning on the same key. */
  private _rules(): Map<string, LevelRule> {
    const general = this._settings(LogConfig);
    const own = this._settings(LogLevelsConfig);
    const cached = this._cache;
    if (cached?.version === this._version && cached.general === general && cached.own === own) {
      return cached.rules;
    }
    const rules = new Map<string, LevelRule>();
    rules.set('*', {
      key: '*',
      level: general?.level ?? 'info',
      source: general === undefined ? 'default' : 'env',
    });
    for (const [key, level] of Object.entries(own?.rules ?? {})) {
      if (LEVEL_KEY.test(key)) {
        rules.set(key, { key, level, source: 'env' });
      }
    }
    for (const [layer, levels] of [
      ['code', this._code],
      ['ota', this._ota],
    ] as const) {
      for (const [key, level] of levels) {
        rules.set(key, { key, level, source: layer });
      }
    }
    this._cache = { version: this._version, general, own, rules };
    return rules;
  }

  /** The longest rule that matches a name: the name itself, a `prefix.*`, then `*`. */
  private _matchRule(name: string): LevelRule {
    const rules = this._rules();
    let best: LevelRule = rules.get('*') ?? { key: '*', level: 'info', source: 'default' };
    let bestLength = -1;
    for (const rule of rules.values()) {
      const key = rule.key;
      let length = -1;
      if (key === name) {
        length = key.length + 1;
      } else if (key.endsWith('.*')) {
        const base = key.slice(0, -2);
        if (name === base || name.startsWith(`${base}.`)) {
          length = base.length;
        }
      }
      if (length > bestLength) {
        best = rule;
        bestLength = length;
      }
    }
    return best;
  }

  /** Applies a patch to one layer; returns the rejected keys. */
  private _patch(layer: Map<string, LogLevel>, patch: LevelPatch): string[] {
    const rejected: string[] = [];
    for (const [key, level] of Object.entries(patch)) {
      const isValid =
        LEVEL_KEY.test(key) &&
        (level === null || (LogLevelItems as readonly string[]).includes(level));
      if (!isValid) {
        rejected.push(key);
      } else if (level === null) {
        layer.delete(key);
      } else {
        layer.set(key, level);
      }
    }
    this._changed();
    return rejected;
  }

  private _changed(): void {
    this._version += 1;
    logger.rulesChanged();
  }

  private _settings<T>(section: new () => T): T | undefined {
    try {
      return config.isLoaded ? config.get(section) : undefined;
    } catch {
      return undefined;
    }
  }

  private _logChange(
    source: 'code' | 'ota',
    patch: LevelPatch,
    rejected: readonly string[],
    change: OtaChange | undefined,
  ): void {
    const log = logger.named('leyyo.log.LogLevels');
    if (rejected.length > 0) {
      log.error('invalid log level rules skipped', {
        source,
        rejected: Object.fromEntries(rejected.map((key) => [key, String(patch[key])])),
      });
    }
    if (change !== undefined) {
      log.info('log levels changed', {
        source,
        actor: change.actor,
        reason: change.reason,
        changes: Object.fromEntries(
          Object.entries(patch).filter(([key]) => !rejected.includes(key)),
        ),
      });
    }
  }

  /** The data, when it has the shape of levels; `undefined` otherwise (it comes from outside). */
  private _levelsOf(data: unknown): LevelsData | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    // It comes from outside: every field is checked, whatever the type says.
    const value = data as Readonly<Record<string, unknown>>;
    const { version, levels, service } = value;
    return typeof version === 'number' &&
      typeof levels === 'object' &&
      levels !== null &&
      (service === undefined || typeof service === 'string')
      ? (value as unknown as LevelsData)
      : undefined;
  }

  /** Whether the levels are for this service and newer than the ones applied. */
  private _isForMe(levels: LevelsData): boolean {
    return (
      (levels.service === undefined || levels.service === systemInfo.serviceName) &&
      levels.version > this._applied
    );
  }

  /**
   * The area of the logger on the hub (docs/hooks.md of leyyo/common-mono, section 6): it
   * declares the names of its loggers, takes the levels the central application sets for them,
   * and their state at start.
   */
  private _joinHub(): void {
    const log = logger.named('leyyo.log.LogLevels');
    hub.area({
      name: 'logger',
      declare: () => ({ service: systemInfo.serviceName, loggers: logger.names() }),
      channels: [
        {
          channel: 'logger.levels-changed',
          mode: 'broadcast',
          apply: (data) => {
            const levels = this._levelsOf(data);
            if (levels === undefined) {
              log.warn('levels of the hub with a wrong shape are skipped');
              return;
            }
            if (!this._isForMe(levels)) {
              return;
            }
            this._applied = levels.version;
            this.ota.setLevels(levels.levels, {
              actor: 'hub',
              ...(levels.reason === undefined ? {} : { reason: levels.reason }),
            });
          },
        },
      ],
      resync: {
        channel: 'logger.levels',
        isOn: () => config.get(LogLevelsConfig).shouldFetchOnStart,
        request: () => ({
          ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
        }),
        apply: (answer) => {
          const levels = this._levelsOf(answer);
          if (levels === undefined || !this._isForMe(levels)) {
            return;
          }
          // The whole state: the hub owns the levels set over the air.
          this._applied = levels.version;
          this.resetLevels('ota');
          this.ota.setLevels(levels.levels, { actor: 'hub', reason: 'the state at start' });
        },
      },
    });
  }
}

/** The log levels of the process. */
export const logLevels: LogLevels = new LogLevelsImpl();
