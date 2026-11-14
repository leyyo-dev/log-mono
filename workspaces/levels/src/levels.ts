import {
  config,
  logger,
  LogConfig,
  LogLevelItems,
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
 * Levels per logger name in layers (environment, code, OTA). It fills `logger.useRules` of
 * leyyo/core; the hub's logger area of `@leyyo/app-hub` feeds its OTA layer.
 */
export interface LogLevels extends LogRules {
  /** Changes made over the air. */
  readonly ota: LogLevelsOta;
  /**
   * Puts the rules behind the logger, once at startup.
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
  /** Back to no rules. Only for tests. */
  $testReset(): void;
}

const LEVEL_KEY = /^(\*|[^*\s]+\.\*|[^*\s]+)$/;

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
        /** The general rule taken from the core's `LOG_LEVEL`. */
        generalRule: LevelRule;
      }
    | undefined;
  /** Invalid keys of `LOG_LEVELS_RULES` already warned about. */
  private readonly _warnedKeys = new Set<string>();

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
  }

  levelOf(name: string): LogLevel | undefined {
    const rule = this._matchRule(name);
    // The general rule taken from `LOG_LEVEL` is the core's own; a `*` of `LOG_LEVELS_RULES`,
    // the code or OTA replaces it and applies here.
    return rule === this._cache?.generalRule ? undefined : rule.level;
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
    this._warnedKeys.clear();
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
    const generalRule: LevelRule = {
      key: '*',
      level: general?.level ?? 'info',
      source: general === undefined ? 'default' : 'env',
    };
    rules.set('*', generalRule);
    const invalid: string[] = [];
    for (const [key, level] of Object.entries(own?.rules ?? {})) {
      if (LEVEL_KEY.test(key)) {
        rules.set(key, { key, level, source: 'env' });
      } else if (!this._warnedKeys.has(key)) {
        this._warnedKeys.add(key);
        invalid.push(key);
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
    this._cache = { version: this._version, general, own, rules, generalRule };
    if (invalid.length > 0) {
      // Logged once the cache is set: the log line asks for the levels again.
      logger
        .named('leyyo.log.LogLevels')
        .warn('invalid LOG_LEVELS_RULES keys skipped', { rejected: invalid });
    }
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
}

/** The log levels of the process. */
export const logLevels: LogLevels = new LogLevelsImpl();
