import { createHash } from 'node:crypto';
import {
  $leyyoAslFields,
  asl,
  LogLevelItems,
  token,
  type AslField,
  type LogLevel,
} from '@leyyo/core';

/** Where a call rule comes from; every layer counts, the most verbose matching rule wins. */
export type CallRuleSource = 'env' | 'code' | 'ota';

/** A level for the calls whose context matches, given in code or over the air (log-69). */
export interface CallLevelRule {
  /**
   * The fields of the call's context and the values that turn it on, all of them (AND): a field
   * of a `defineAslRules` set by its name (`tenant`), a field of a DTO in it by a dotted path
   * (`user.id`); a list of values means one of them.
   */
  readonly when: Readonly<Record<string, string | readonly string[]>>;
  /** The level of every logger in a matching call, when it is more verbose than the logger's. */
  readonly level: LogLevel;
  /** How long the rule holds, at most `MAX_CALL_RULE_TTL_MS`. */
  readonly ttlMs: number;
}

/** A call rule in effect, as `logLevels.callLevels()` lists it. */
export interface CallLevelInfo {
  /** The conditions; the values of a `pii` field are shown as their hash. */
  readonly when: Readonly<Record<string, readonly string[]>>;
  readonly level: LogLevel;
  readonly source: CallRuleSource;
  /** When the rule ends (milliseconds since the epoch); none for a rule of the environment. */
  readonly expiresAt?: number;
}

/** The longest time a call rule of the code or OTA holds: one day. */
export const MAX_CALL_RULE_TTL_MS = 86_400_000;

/** A condition ready to match: the field, the path inside its value and the accepted values. */
interface Condition {
  readonly key: string;
  readonly fields: readonly AslField[];
  readonly path: readonly string[];
  /** The accepted values; for a `pii` field their hashes. */
  readonly values: ReadonlySet<string>;
  readonly isPii: boolean;
}

/** A rule ready to match. */
interface CompiledRule {
  readonly conditions: readonly Condition[];
  readonly level: LogLevel;
  readonly source: CallRuleSource;
  readonly expiresAt: number | undefined;
}

/** What one call matched, kept in its context: computed again only when it was incomplete. */
interface CallMatch {
  readonly version: number;
  readonly level: LogLevel | undefined;
  /** Every field the rules name had a value when it was matched. */
  readonly isComplete: boolean;
}

const CALL_MATCH = token<CallMatch>('leyyo.log.CallLevel', { snapshot: 'omit' });

/** How verbose a level is: higher writes more. `silent` is no level a call can ask for. */
const VERBOSITY: Readonly<Record<LogLevel, number>> = {
  silent: -1,
  fatal: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
  trace: 5,
};

/** Rules of one layer, checked and ready to apply. */
export interface PreparedCallRules {
  readonly source: CallRuleSource;
  readonly rules: readonly unknown[];
}

/** A rule that could not be taken, and why. */
export interface RejectedCallRule {
  readonly index: number;
  readonly reason: string;
}

/**
 * The call rules of every layer and their match per call. Used by `logLevels` only.
 * @internal
 */
export class CallRules {
  private _rules: CompiledRule[] = [];
  private _version = 0;

  /** Whether any rule is in effect; expired rules are dropped first. */
  hasRules(): boolean {
    this._prune(Date.now());
    return this._rules.length > 0;
  }

  /** The rules in effect. */
  list(): readonly CallLevelInfo[] {
    this._prune(Date.now());
    return this._rules.map((r) => this._info(r));
  }

  /** How many rules a layer holds. */
  sizeOf(source: CallRuleSource): number {
    return this._rules.filter((r) => r.source === source).length;
  }

  /**
   * Checks the rules of a layer before they apply: the valid ones ready to match, the others with
   * their reason. A rule of the environment has no end; one of the code or OTA needs `ttlMs`.
   */
  prepare(
    source: CallRuleSource,
    rules: readonly CallLevelRule[],
    now: number,
  ): { readonly prepared: PreparedCallRules; readonly rejected: RejectedCallRule[] } {
    const rejected: RejectedCallRule[] = [];
    const compiled: CompiledRule[] = [];
    rules.forEach((rule, index) => {
      const made = this._compile(rule, source, now);
      if (typeof made === 'string') {
        rejected.push({ index, reason: made });
      } else {
        compiled.push(made);
      }
    });
    return { prepared: { source, rules: compiled }, rejected };
  }

  /** The prepared rules as `list` shows them, for the audit line of a change. */
  describe(prepared: PreparedCallRules): readonly CallLevelInfo[] {
    return (prepared.rules as readonly CompiledRule[]).map((r) => this._info(r));
  }

  /** Replaces the rules of the prepared layer. */
  apply(prepared: PreparedCallRules): void {
    this._rules = [
      ...this._rules.filter((r) => r.source !== prepared.source),
      ...(prepared.rules as CompiledRule[]),
    ];
    this._version += 1;
  }

  /**
   * Reads `LOG_LEVELS_CALL`: rules split by `;`, each `field:value[|value][,field:value]=level`
   * (`tenant.id:42=debug;user.id:7|8,tenant.id:42=trace`). A part that can't be read is returned
   * in `invalid`.
   */
  parse(text: string): { readonly rules: CallLevelRule[]; readonly invalid: string[] } {
    const rules: CallLevelRule[] = [];
    const invalid: string[] = [];
    for (const part of text.split(';')) {
      const item = part.trim();
      if (item === '') {
        continue;
      }
      const at = item.lastIndexOf('=');
      const when: Record<string, string[]> = {};
      let isValid = at > 0;
      for (const condition of isValid ? item.slice(0, at).split(',') : []) {
        const colon = condition.indexOf(':');
        const key = condition.slice(0, colon).trim();
        const values = condition
          .slice(colon + 1)
          .split('|')
          .map((v) => v.trim())
          .filter((v) => v !== '');
        if (colon <= 0 || key === '' || values.length === 0) {
          isValid = false;
          break;
        }
        when[key] = values;
      }
      if (isValid) {
        // The level is checked with the rule; the environment's rules have no end.
        rules.push({ when, level: item.slice(at + 1).trim() as LogLevel, ttlMs: 0 });
      } else {
        invalid.push(item);
      }
    }
    return { rules, invalid };
  }

  private _info(r: CompiledRule): CallLevelInfo {
    return {
      when: Object.fromEntries(r.conditions.map((c) => [c.key, [...c.values]])),
      level: r.level,
      source: r.source,
      ...(r.expiresAt === undefined ? {} : { expiresAt: r.expiresAt }),
    };
  }

  /** The level of the running call: the most verbose rule it matches, once per call. */
  levelOfCall(): LogLevel | undefined {
    if (!asl.isActive || this._rules.length === 0) {
      return undefined;
    }
    const kept = asl.find(CALL_MATCH);
    if (kept?.version === this._version && kept.isComplete) {
      return kept.level;
    }
    const now = Date.now();
    if (this._prune(now)) {
      return this.levelOfCall();
    }
    let level: LogLevel | undefined;
    let isComplete = true;
    for (const rule of this._rules) {
      let isMatch = true;
      for (const condition of rule.conditions) {
        const value = this._valueOf(condition);
        if (value === undefined) {
          isComplete = false;
          isMatch = false;
          break;
        }
        const seen = condition.isPii ? this._hash(value) : value;
        if (!condition.values.has(seen)) {
          isMatch = false;
          break;
        }
      }
      if (isMatch && (level === undefined || VERBOSITY[rule.level] > VERBOSITY[level])) {
        level = rule.level;
      }
    }
    asl.set(CALL_MATCH, { version: this._version, level, isComplete });
    return level;
  }

  /** Back to no rules. */
  clear(source?: CallRuleSource): void {
    this._rules = source === undefined ? [] : this._rules.filter((r) => r.source !== source);
    this._version += 1;
  }

  /** The hash a `pii` value is kept as: a rule and its audit line hold no personal data. */
  private _hash(value: string): string {
    return `sha256:${createHash('sha256').update(value).digest('hex')}`;
  }

  /** Drops the expired rules; whether any was dropped. */
  private _prune(now: number): boolean {
    const kept = this._rules.filter((r) => r.expiresAt === undefined || r.expiresAt > now);
    if (kept.length === this._rules.length) {
      return false;
    }
    this._rules = kept;
    this._version += 1;
    return true;
  }

  /** The value a condition reads in the running call, as text; `undefined` when unset. */
  private _valueOf(condition: Condition): string | undefined {
    for (const field of condition.fields) {
      let value: unknown = asl.find(field.token);
      for (const part of condition.path) {
        value =
          typeof value === 'object' && value !== null
            ? (value as Readonly<Record<string, unknown>>)[part]
            : undefined;
      }
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
      }
    }
    return undefined;
  }

  /** A rule ready to match, or why it can't be taken. */
  private _compile(
    rule: CallLevelRule,
    source: CallRuleSource,
    now: number,
  ): CompiledRule | string {
    // Rules may come from outside (OTA): the values are checked, whatever the type says.
    const raw = rule as Partial<Record<keyof CallLevelRule, unknown>>;
    if (!(LogLevelItems as readonly unknown[]).includes(raw.level) || raw.level === 'silent') {
      return `level is one of ${LogLevelItems.filter((l) => l !== 'silent').join(', ')}`;
    }
    let expiresAt: number | undefined;
    if (source !== 'env') {
      if (
        typeof raw.ttlMs !== 'number' ||
        !Number.isInteger(raw.ttlMs) ||
        raw.ttlMs <= 0 ||
        raw.ttlMs > MAX_CALL_RULE_TTL_MS
      ) {
        return `ttlMs is a whole number of milliseconds from 1 to ${String(MAX_CALL_RULE_TTL_MS)}`;
      }
      expiresAt = now + raw.ttlMs;
    }
    const when = raw.when;
    if (typeof when !== 'object' || when === null || Object.keys(when).length === 0) {
      return 'when names at least one field of the context';
    }
    const all = $leyyoAslFields();
    const conditions: Condition[] = [];
    for (const [key, given] of Object.entries(when as Readonly<Record<string, unknown>>)) {
      const [name = '', ...path] = key.split('.');
      const fields = all.filter((f) => f.name === name);
      if (fields.length === 0) {
        return `${name} is no field of a defineAslRules set`;
      }
      const list = Array.isArray(given) ? (given as unknown[]) : [given];
      if (list.length === 0 || list.some((v) => typeof v !== 'string' || v === '')) {
        return `the values of ${key} are texts`;
      }
      const isPii = fields.some((f) => f.rule.pii === true);
      conditions.push({
        key,
        fields,
        path,
        values: new Set((list as string[]).map((v) => (isPii ? this._hash(v) : v))),
        isPii,
      });
    }
    return { conditions, level: raw.level as LogLevel, source, expiresAt };
  }
}
