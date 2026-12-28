import { LogLevelItems, type LogLevel } from '@leyyo/core';

const LEVEL_KEY = /^(\*|[^*\s]+\.\*|[^*\s]+)$/;

/** The longest key OTA may set, a rule key or a PII key, in characters. */
export const MAX_KEY_LENGTH = 256;

/** A rule as a layer keeps it. */
export interface LayerLevel {
  readonly level: LogLevel;
  /** When the rule ends, in milliseconds since the epoch; missing without an end. */
  readonly expiresAt?: number;
}

/** Reads the keys and values of level rules, which may come from outside whatever the type says. */
interface LevelRuleTool {
  /** Whether a text is the key of a rule: `*`, a name, or a prefix ending with `.*`. */
  isKey(key: string): boolean;
  /**
   * The rule a value of a patch sets: `null` for one that removes it, or whose end has passed;
   * `undefined` for a value that is none.
   */
  parse(value: unknown): LayerLevel | null | undefined;
  /** A value of a patch as text, for the line that says it was skipped. */
  toText(value: unknown): string;
}

class LevelRuleToolImpl implements LevelRuleTool {
  isKey(key: string): boolean {
    return LEVEL_KEY.test(key);
  }

  parse(value: unknown): LayerLevel | null | undefined {
    if (value === null) {
      return null;
    }
    if (this._isLevel(value)) {
      return { level: value };
    }
    const { level, expiresAt } = (typeof value === 'object' ? value : {}) as Partial<
      Record<keyof LayerLevel, unknown>
    >;
    if (
      !this._isLevel(level) ||
      typeof expiresAt !== 'number' ||
      !Number.isSafeInteger(expiresAt)
    ) {
      return undefined;
    }
    return expiresAt <= Date.now() ? null : { level, expiresAt };
  }

  toText(value: unknown): string {
    if (value === undefined) {
      return 'undefined';
    }
    return typeof value === 'string' ? value : JSON.stringify(value);
  }

  private _isLevel(value: unknown): value is LogLevel {
    return (LogLevelItems as readonly unknown[]).includes(value);
  }
}

/** Reads the keys and values of level rules. */
export const levelRuleTool: LevelRuleTool = new LevelRuleToolImpl();
