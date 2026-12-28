import { createHash, randomInt } from 'node:crypto';
import {
  $leyyoAslFields,
  asl,
  aslInboundFilter,
  defineAslRules,
  LogLevelItems,
  nameMatcher,
  propagation,
  token,
  type AslField,
  type LogLevel,
} from '@leyyo/core';
import { levelRuleTool, MAX_KEY_LENGTH } from './level-rule.tool.ts';
import { FQN } from './leyyo/namespace.ts';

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
  /**
   * The loggers the rule holds for, as a key of the name rules: a name (`velo.orders.OrderService`),
   * or a prefix over whole parts (`velo.orders.*`); every logger when left out (log-100).
   */
  readonly logger?: string;
  /**
   * The level of the loggers (`logger`) in a matching call, when it is more verbose than the
   * logger's own.
   */
  readonly level: LogLevel;
  /** How long the rule holds, at most `MAX_CALL_RULE_TTL_MS`. */
  readonly ttlMs: number;
  /**
   * The part of the matching calls the rule holds for, from 0 to 1 (`0.1`: one call in ten); all
   * of them when left out. Decided once per call where it enters and carried on in `baggage`
   * (`leyyo.log.Call.levelRoll`), so a call has the same level in every service on its way.
   */
  readonly sample?: number;
}

/** A call rule in effect, as `logLevels.callLevels()` lists it. */
export interface CallLevelInfo {
  /** The conditions; the values of a `pii` field are shown as their hash. */
  readonly when: Readonly<Record<string, readonly string[]>>;
  /** The loggers it holds for; missing when it holds for all of them. */
  readonly logger?: string;
  readonly level: LogLevel;
  readonly source: CallRuleSource;
  /** When the rule ends (milliseconds since the epoch); none for a rule of the environment. */
  readonly expiresAt?: number;
  /** The part of the matching calls it holds for; missing when it holds for all of them. */
  readonly sample?: number;
}

/** The longest time a call rule of the code or OTA holds: one day. */
export const MAX_CALL_RULE_TTL_MS = 86_400_000;

/** The rolls of a call: `0000` to `9999`; a rule with `sample` holds below `sample * ROLLS`. */
const ROLLS = 10_000;
const ROLL_TEXT = /^\d{4}$/;

/**
 * The roll of a call for the sampled rules, made where the call enters and carried in `baggage`,
 * so every service on the way takes the same decision. Four digits as text: its `maxLength` bounds
 * its entry in the header (common-1790), and a value that is no roll is dropped when it comes in.
 */
const ROLL_RULE = {
  type: 'leyyo.core.PlainText',
  propagate: true,
  maxLength: 4,
} as const;
const callSample = defineAslRules<{ levelRoll: string }>(FQN.of('Call'), {
  levelRoll: ROLL_RULE,
});
aslInboundFilter(callSample.tokens.levelRoll, (v) =>
  typeof v === 'string' && ROLL_TEXT.test(v) ? v : undefined,
);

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
  /** The pattern of the loggers it holds for; `undefined`: every logger. */
  readonly logger: string | undefined;
  readonly level: LogLevel;
  readonly source: CallRuleSource;
  readonly expiresAt: number | undefined;
  /** The rolls below which the rule holds (`sample * ROLLS`); `undefined`: every call. */
  readonly below: number | undefined;
}

/** The level a matching rule gives to the loggers its pattern names. */
interface NamedLevel {
  readonly logger: string;
  readonly level: LogLevel;
}

/** What one call matched, kept in its context: computed again only when it was incomplete. */
interface CallMatch {
  readonly version: number;
  /** The most verbose level of the matching rules for every logger. */
  readonly level: LogLevel | undefined;
  /** The matching rules for some loggers only, each asked with the name of the logger. */
  readonly named: readonly NamedLevel[];
  /** Every field the rules name had a value when it was matched. */
  readonly isComplete: boolean;
}

const CALL_MATCH = token<CallMatch>(FQN.of('CallLevel'), { snapshot: 'omit' });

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

  constructor() {
    // The roll is made where the call enters, also when this service logs nothing before its first
    // outgoing call: the next services then take the same decision (log-77).
    propagation.onOutbound(() => {
      this._rollOutbound();
    });
  }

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
   * with an optional `@sample` and then an optional `/logger`
   * (`tenant.id:42=debug;user.id:7|8,tenant.id:42=trace@0.1/velo.orders.*`). A part that can't be
   * read is returned in `invalid`.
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
        // The level and the sample are checked with the rule; the environment's rules have no end.
        const result = item.slice(at + 1);
        const slash = result.indexOf('/');
        const [level = '', sample] = (slash < 0 ? result : result.slice(0, slash)).split('@');
        rules.push({
          when,
          ...(slash < 0 ? {} : { logger: result.slice(slash + 1).trim() }),
          level: level.trim() as LogLevel,
          ttlMs: 0,
          ...(sample === undefined ? {} : { sample: sample.trim() === '' ? NaN : Number(sample) }),
        });
      } else {
        invalid.push(item);
      }
    }
    return { rules, invalid };
  }

  private _info(r: CompiledRule): CallLevelInfo {
    return {
      when: Object.fromEntries(r.conditions.map((c) => [c.key, [...c.values]])),
      ...(r.logger === undefined ? {} : { logger: r.logger }),
      level: r.level,
      source: r.source,
      ...(r.expiresAt === undefined ? {} : { expiresAt: r.expiresAt }),
      ...(r.below === undefined ? {} : { sample: r.below / ROLLS }),
    };
  }

  /** The level the running call gives a logger: the most verbose rule that matches both. */
  levelOfCall(name: string): LogLevel | undefined {
    const match = this._matchOfCall();
    let level = match?.level;
    for (const named of match?.named ?? []) {
      if (nameMatcher.matches(named.logger, name)) {
        level = this._louder(level, named.level);
      }
    }
    return level;
  }

  /** What the running call matches, worked out once per call and kept in its context. */
  private _matchOfCall(): CallMatch | undefined {
    if (!asl.isActive || this._rules.length === 0) {
      return undefined;
    }
    const kept = asl.find(CALL_MATCH);
    if (kept?.version === this._version && kept.isComplete) {
      return kept;
    }
    if (this._prune(Date.now())) {
      return this._matchOfCall();
    }
    let level: LogLevel | undefined;
    const named: NamedLevel[] = [];
    let isComplete = true;
    let roll: number | undefined;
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
      if (isMatch && rule.below !== undefined) {
        roll ??= this._roll();
        isMatch = roll < rule.below;
      }
      if (isMatch && rule.logger !== undefined) {
        named.push({ logger: rule.logger, level: rule.level });
      } else if (isMatch) {
        level = this._louder(level, rule.level);
      }
    }
    const match: CallMatch = { version: this._version, level, named, isComplete };
    asl.set(CALL_MATCH, match);
    return match;
  }

  /** The more verbose of two levels. */
  private _louder(level: LogLevel | undefined, other: LogLevel): LogLevel {
    return level === undefined || VERBOSITY[other] > VERBOSITY[level] ? other : level;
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

  /** Makes the roll of the running call before it leaves, when a sampled rule is loaded. */
  private _rollOutbound(): void {
    if (
      asl.isActive &&
      callSample.levelRoll === undefined &&
      this._rules.some((r) => r.below !== undefined)
    ) {
      this._roll();
    }
  }

  /**
   * The roll of the running call: the one it came with (a service before it rolled), else a new
   * one, kept in its context so the calls it makes carry it on.
   */
  private _roll(): number {
    const given = callSample.levelRoll;
    if (given !== undefined && ROLL_TEXT.test(given)) {
      return Number(given);
    }
    const roll = randomInt(ROLLS);
    try {
      callSample.set('levelRoll', String(roll).padStart(4, '0'));
    } catch {
      // A context that takes no value (a frozen or foreign kind): the roll holds for this service.
    }
    return roll;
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
    const pattern = raw.logger;
    if (
      pattern !== undefined &&
      (typeof pattern !== 'string' ||
        !levelRuleTool.isKey(pattern) ||
        pattern.length > MAX_KEY_LENGTH)
    ) {
      return `logger is a name or a prefix ending with .*, at most ${String(MAX_KEY_LENGTH)} characters`;
    }
    const sample = raw.sample;
    if (
      sample !== undefined &&
      (typeof sample !== 'number' || !Number.isFinite(sample) || sample < 0 || sample > 1)
    ) {
      return 'sample is a number from 0 to 1';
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
      if (fields.some((f) => f.rule.secret === true)) {
        return `${name} is a secret and cannot be a condition`;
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
    return {
      conditions,
      logger: pattern === '*' ? undefined : pattern,
      level: raw.level as LogLevel,
      source,
      expiresAt,
      // A sample of 1 holds for every call and needs no roll.
      below: sample === undefined || sample === 1 ? undefined : Math.round(sample * ROLLS),
    };
  }
}
