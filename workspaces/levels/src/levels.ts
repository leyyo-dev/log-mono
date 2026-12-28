import { nameMatcher, config, logger, LogConfig, type LogLevel, type LogRules } from '@leyyo/core';
import { LogLevelsConfig } from './config/log-levels.config.ts';
import {
  CallRules,
  type CallLevelInfo,
  type CallLevelRule,
  type CallRuleSource,
  type RejectedCallRule,
} from './call-rules.ts';
import { levelRuleTool, MAX_KEY_LENGTH, type LayerLevel } from './level-rule.tool.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('LogLevels'));

/** Where a level rule comes from; later ones win: default < env < code < OTA. */
export type LevelSource = 'default' | 'env' | 'code' | 'ota';

/** One level rule, e.g. `velo.orders.*` → `debug` from OTA. */
export interface LevelRule {
  /** `*`, a name, or a prefix ending with `.*`. */
  readonly key: string;
  readonly level: LogLevel;
  readonly source: LevelSource;
  /** When an OTA rule ends by itself (milliseconds since the epoch); missing without an end. */
  readonly expiresAt?: number;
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

/**
 * A level of OTA that ends by itself (log-101). The end is a moment, not a duration: a pod that
 * starts late, or takes the state again after the hub was away, ends it at the same time as the others.
 */
export interface EndingLevel {
  readonly level: LogLevel;
  /** When the rule ends, in milliseconds since the epoch. */
  readonly expiresAt: number;
}

/** A level patch of OTA: a level, a level with an end, or `null`, which removes the rule. */
export type OtaLevelPatch = Readonly<Record<string, LogLevel | EndingLevel | null>>;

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
   * or environment rule applies again). `{ level, expiresAt }` is a rule that the pod itself ends at
   * that moment, also while the hub is away: as `null` then would; one whose end has passed removes
   * the rule at once. A key holds one OTA rule, so an ending one replaces one without an end.
   * Invalid keys or levels are skipped and logged; the change
   * itself is logged with its actor before it applies, at `warn` through the audit logger
   * `leyyo.audit.LogLevels` (tagged `audit`), which no OTA rule reaches (`AUDIT_LOGGER`). Returns
   * the rejected keys.
   */
  setLevels(patch: OtaLevelPatch, change: OtaChange): readonly string[];
  /**
   * Adds PII keys (`true`) or removes keys OTA added before (`null`); keys of the environment,
   * the code or the built-in list cannot be removed, so OTA only widens the masking. Invalid
   * entries are skipped and logged; the change is logged with its actor. Returns the rejected
   * keys.
   * @see GDPR
   */
  setPiiKeys(patch: PiiKeyPatch, change: OtaChange): readonly string[];
  /**
   * Replaces the call rules of OTA (log-69): a level for the calls whose context matches, in every
   * logger but the audit loggers, only ever more verbose. Each rule needs `ttlMs`; together with
   * the name rules OTA holds at most 1000. Written through `leyyo.audit.LogLevels` before it
   * applies, the values of a `pii` field as their hash. Returns the rules left out, with why.
   */
  setCallLevels(rules: readonly CallLevelRule[], change: OtaChange): readonly RejectedCallRule[];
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
  /**
   * Replaces the call rules of the code (log-69); OTA's and the environment's (`LOG_LEVELS_CALL`)
   * stay. Returns the rules left out, with why.
   */
  setCallLevels(rules: readonly CallLevelRule[]): readonly RejectedCallRule[];
  /** The call rules in effect, of every layer; the most verbose one a call matches wins. */
  callLevels(): readonly CallLevelInfo[];
  /** Removes every rule of a layer, its call rules too; the layers below apply again. */
  resetLevels(layer: 'code' | 'ota'): this;
  /** The rules in effect, one per key, with the layer each comes from. */
  levels(): readonly LevelRule[];
  /** The level of a logger name and the rule it comes from. */
  match(name: string): LevelMatch;
  /** Back to no rules. Only for tests. */
  $testReset(): void;
}

/**
 * The most rules the OTA layer holds, and the most PII keys OTA adds: what comes over the air is
 * signed, still a sender with a bug must not grow the maps (and the walk of `match`) without end.
 * Entries past it are rejected and logged; removing entries makes room again.
 */
const MAX_OTA_ENTRIES = 1000;

/** The bounds of a layer: how many entries it holds and how long a key may be. */
interface LayerLimit {
  readonly maxEntries: number;
  readonly maxKeyLength: number;
}

/** The bounds of the OTA layer and of the PII keys OTA adds. */
const OTA_LIMIT: LayerLimit = { maxEntries: MAX_OTA_ENTRIES, maxKeyLength: MAX_KEY_LENGTH };

/**
 * The loggers of the audit lines (`leyyo.audit` and below, e.g. `leyyo.audit.hub`): the OTA layer
 * never reaches them, so a change over the air (`*: silent` from the hub) can neither hide itself
 * nor the changes after it. Only the environment and the code set their levels.
 */
export const AUDIT_LOGGER = 'leyyo.audit';

/**
 * The longest wait for the end of a rule before the clock is asked again: a timer counts neither
 * the sleep of a machine nor a correction of its clock, and takes at most 24.8 days.
 */
const MAX_WAIT_MS = 3_600_000;

const auditLog = logger.named(`${AUDIT_LOGGER}.LogLevels`).tagged('audit');

class LogLevelsImpl implements LogLevels {
  private readonly _code = new Map<string, LayerLevel>();
  private readonly _ota = new Map<string, LayerLevel>();
  /** Waits for the next end of an OTA rule; none while no rule has an end. */
  private _endTimer: NodeJS.Timeout | undefined;
  private readonly _otaPiiKeys = new Set<string>();
  private readonly _calls = new CallRules();
  /** The `LOG_LEVELS_CALL` the environment rules were read from. */
  private _envCall: string | undefined;
  private _version = 0;
  private _cache:
    | {
        version: number;
        general: LogConfig | undefined;
        own: LogLevelsConfig | undefined;
        rules: Map<string, LevelRule>;
        /** The rules without the OTA layer, for the audit loggers. */
        auditRules: Map<string, LevelRule>;
        /** The general rule taken from the core's `LOG_LEVEL`. */
        generalRule: LevelRule;
      }
    | undefined;
  /** Invalid keys of `LOG_LEVELS_RULES` already warned about. */
  private readonly _warnedKeys = new Set<string>();

  readonly ota: LogLevelsOta = {
    setLevels: (patch, change) => {
      // Written before it applies, through an audit logger OTA never reaches: a change that
      // silences everything is still seen, and so is every change after it.
      // The call rules of OTA count in the same limit; a rule that has ended does not.
      this._endLevels();
      const limit = { ...OTA_LIMIT, maxEntries: MAX_OTA_ENTRIES - this._calls.sizeOf('ota') };
      const rejected = this._rejectedOf(patch, this._ota, limit);
      this._logChange('ota', patch, rejected, change);
      this._patch(this._ota, patch, limit);
      this._waitForEnd();
      return rejected;
    },
    setCallLevels: (rules, change) => {
      this._endLevels();
      const { prepared, rejected } = this._calls.prepare('ota', rules, Date.now());
      const room = MAX_OTA_ENTRIES - this._ota.size;
      const described = this._calls.describe(prepared);
      if (described.length > room) {
        // Over the limit: nothing applies, every rule is left out.
        const all = rules.map((_rule, index) => ({
          index,
          reason: `OTA holds at most ${String(MAX_OTA_ENTRIES)} rules`,
        }));
        log.error('invalid log call levels skipped', { source: 'ota', rejected: all });
        return all;
      }
      if (rejected.length > 0) {
        log.error('invalid log call levels skipped', { source: 'ota', rejected });
      }
      // Written before it applies, like the name rules.
      auditLog.warn('log call levels changed', {
        source: 'ota',
        actor: change.actor,
        reason: change.reason,
        rules: described,
      });
      this._calls.apply(prepared);
      this._changed();
      return rejected;
    },
    setPiiKeys: (patch, change) => {
      const rejected: string[] = [];
      // OTA data comes from outside: the values are checked, whatever the type says.
      for (const [key, value] of Object.entries(patch as Readonly<Record<string, unknown>>)) {
        const name = key.trim().toLowerCase();
        if (
          name === '' ||
          name.length > OTA_LIMIT.maxKeyLength ||
          (value !== true && value !== null) ||
          (value === true &&
            !this._otaPiiKeys.has(name) &&
            this._otaPiiKeys.size >= OTA_LIMIT.maxEntries)
        ) {
          rejected.push(key);
        } else if (value) {
          this._otaPiiKeys.add(name);
        } else {
          this._otaPiiKeys.delete(name);
        }
      }
      this._changed();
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

  hasCallRules(): boolean {
    this._rules();
    return this._calls.hasRules();
  }

  callLevelOf(name: string): LogLevel | undefined {
    return this._isAudit(name) ? undefined : this._calls.levelOfCall(name);
  }

  setCallLevels(rules: readonly CallLevelRule[]): readonly RejectedCallRule[] {
    const { prepared, rejected } = this._calls.prepare('code', rules, Date.now());
    if (rejected.length > 0) {
      log.error('invalid log call levels skipped', { source: 'code', rejected });
    }
    this._calls.apply(prepared);
    this._changed();
    return rejected;
  }

  callLevels(): readonly CallLevelInfo[] {
    this._rules();
    return this._calls.list();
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
    this._calls.clear(layer);
    this._waitForEnd();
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
    this._waitForEnd();
    this._otaPiiKeys.clear();
    this._warnedKeys.clear();
    this._calls.clear();
    this._envCall = undefined;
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
      if (levelRuleTool.isKey(key)) {
        rules.set(key, { key, level, source: 'env' });
      } else if (!this._warnedKeys.has(key)) {
        this._warnedKeys.add(key);
        invalid.push(key);
      }
    }
    for (const [key, rule] of this._code) {
      rules.set(key, { key, ...rule, source: 'code' });
    }
    const auditRules = new Map(rules);
    for (const [key, rule] of this._ota) {
      rules.set(key, { key, ...rule, source: 'ota' });
    }
    this._readEnvCalls(own?.call ?? '');
    this._cache = { version: this._version, general, own, rules, auditRules, generalRule };
    if (invalid.length > 0) {
      // Logged once the cache is set: the log line asks for the levels again.
      log.warn('invalid LOG_LEVELS_RULES keys skipped', { rejected: invalid });
    }
    return rules;
  }

  /** Takes the call rules of `LOG_LEVELS_CALL` when it changed; a wrong rule is warned once. */
  private _readEnvCalls(text: string): void {
    if (text === this._envCall) {
      return;
    }
    this._envCall = text;
    const { rules, invalid } = this._calls.parse(text);
    const { prepared, rejected } = this._calls.prepare('env' satisfies CallRuleSource, rules, 0);
    this._calls.apply(prepared);
    if (invalid.length > 0 || rejected.length > 0) {
      log.warn('invalid LOG_LEVELS_CALL rules skipped', { invalid, rejected });
    }
  }

  /** Removes the OTA rules whose end has passed; the layers below apply again. */
  private _endLevels(): void {
    const now = Date.now();
    const ended = [...this._ota].filter(([, r]) => r.expiresAt !== undefined && r.expiresAt <= now);
    if (ended.length === 0) {
      return;
    }
    for (const [key] of ended) {
      this._ota.delete(key);
    }
    this._changed();
    auditLog.info('log levels ended', { source: 'ota', keys: ended.map(([key]) => key) });
  }

  /** Waits for the next end of an OTA rule. The timer never keeps the process running. */
  private _waitForEnd(): void {
    clearTimeout(this._endTimer);
    this._endTimer = undefined;
    const ends = [...this._ota.values()].flatMap((r) => r.expiresAt ?? []);
    if (ends.length === 0) {
      return;
    }
    const waitMs = ends.reduce((a, b) => Math.min(a, b)) - Date.now();
    this._endTimer = setTimeout(
      () => {
        this._endLevels();
        this._waitForEnd();
      },
      Math.min(Math.max(waitMs, 0), MAX_WAIT_MS),
    );
    this._endTimer.unref();
  }

  /** Whether a logger writes audit lines, which no OTA or call rule reaches. */
  private _isAudit(name: string): boolean {
    return name === AUDIT_LOGGER || name.startsWith(`${AUDIT_LOGGER}.`);
  }

  /** The most specific rule that matches a name (`nameMatcher`): the name, a `prefix.*`, `*`. */
  private _matchRule(name: string): LevelRule {
    const all = this._rules();
    const isAudit = this._isAudit(name);
    const rules = isAudit ? (this._cache?.auditRules ?? all) : all;
    return (
      nameMatcher.best(rules.values(), name, (r) => r.key) ?? {
        key: '*',
        level: 'info',
        source: 'default',
      }
    );
  }

  /**
   * The keys of a patch that are not valid (a wrong key or level) or, with a limit, do not fit
   * into the layer: a key that is too long, or a new key once the layer is full.
   */
  private _rejectedOf(
    patch: OtaLevelPatch,
    layer?: ReadonlyMap<string, LayerLevel>,
    limit?: LayerLimit,
  ): string[] {
    const rejected: string[] = [];
    let size = layer?.size ?? 0;
    for (const [key, value] of Object.entries(patch)) {
      const rule = levelRuleTool.parse(value);
      if (!levelRuleTool.isKey(key) || rule === undefined) {
        rejected.push(key);
      } else if (limit === undefined && rule?.expiresAt !== undefined) {
        // Only OTA ends its rules by itself.
        rejected.push(key);
      } else if (layer !== undefined && limit !== undefined) {
        if (key.length > limit.maxKeyLength) {
          rejected.push(key);
        } else if (rule === null) {
          size -= layer.has(key) ? 1 : 0;
        } else if (!layer.has(key)) {
          if (size >= limit.maxEntries) {
            rejected.push(key);
          } else {
            size += 1;
          }
        }
      }
    }
    return rejected;
  }

  /** Applies a patch to one layer, within its limit when it has one; returns the rejected keys. */
  private _patch(
    layer: Map<string, LayerLevel>,
    patch: OtaLevelPatch,
    limit?: LayerLimit,
  ): string[] {
    const rejected = this._rejectedOf(patch, layer, limit);
    const skipped = new Set(rejected);
    for (const [key, value] of Object.entries(patch)) {
      const rule = skipped.has(key) ? undefined : levelRuleTool.parse(value);
      if (rule === null) {
        layer.delete(key);
      } else if (rule !== undefined) {
        layer.set(key, rule);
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
    patch: OtaLevelPatch,
    rejected: readonly string[],
    change: OtaChange | undefined,
  ): void {
    if (rejected.length > 0) {
      log.error('invalid log level rules skipped', {
        source,
        rejected: Object.fromEntries(
          rejected.map((key) => [key, levelRuleTool.toText(patch[key])]),
        ),
      });
    }
    if (change !== undefined) {
      auditLog.warn('log levels changed', {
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
