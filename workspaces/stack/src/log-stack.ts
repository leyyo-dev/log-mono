import { config, DeveloperError, lifecycleExtensions, logger } from '@leyyo/core';
import { LogStackConfig } from './config/log-stack.config.ts';
import { StackShortener } from './stack-shortener.ts';

/**
 * Shorter stacks in log lines: the project's paths as `~/`, `node_modules/` as `$/`, npm scopes as
 * `#letter`, and no Node internal frames. It fills `logger.useStackShaper` of leyyo/core.
 */
export interface LogStack {
  /**
   * Puts the shortening behind the logger, once at startup; the working directory is a project
   * path from the start. At the start of the application the legend is logged once.
   * @throws {DeveloperError} `leyyo.core.log.already-set` when the logger has a stack shaper.
   */
  install(): void;
  /**
   * Writes an npm scope as a letter in stacks: `addShortcut('m', 'mercedes')` writes
   * `@mercedes/` as `#m/`; `@leyyo` is always `#_`.
   * @throws {DeveloperError} `leyyo.log.stack.invalid-shortcut`, `leyyo.log.stack.duplicate-shortcut`.
   */
  addShortcut(letter: string, scope: string): this;
  /** Adds a path prefix of the project, written as `~/` in stacks. */
  addPrefix(prefix: string): this;
  /**
   * Sets in code, once, whether `node_modules/` is written as `$/` (true by default).
   * @throws {DeveloperError} `leyyo.log.stack.already-set`.
   */
  setCompact(isCompact: boolean): this;
  /**
   * Sets in code, once, the folders dropped at the start of the project's and the scoped
   * packages' stack paths (`dist` and `src` by default; never `bin`).
   * @throws {DeveloperError} `leyyo.log.stack.already-set`, `leyyo.log.stack.invalid-strip-dir`
   * for `bin` or a name that is not one folder.
   */
  setStripDirs(dirs: readonly string[]): this;
  /** What the shortcuts stand for: `~=/srv/app/, $=node_modules, #m=@mercedes, #_=@leyyo`. */
  legend(): string;
  /** A stack shortened with the settings in effect. */
  shorten(stack: string): string;
  /** Back to the working directory as the only prefix and no code settings. Only for tests. */
  $testReset(): void;
}

const SHORTCUT_LETTER = /^[a-z]$/;
const SCOPE_NAME = /^[a-z0-9][a-z0-9._-]*$/;
const STRIP_DIR = /^[^/\\]+$/;

class LogStackImpl implements LogStack {
  /** Letter → npm scope without `@`. */
  private readonly _shortcuts = new Map<string, string>();
  private readonly _prefixes: string[] = [process.cwd()];
  private _isCompact: boolean | undefined;
  private _stripDirs: readonly string[] | undefined;
  private _version = 0;
  private _cache:
    | { version: number; settings: LogStackConfig | undefined; shortener: StackShortener }
    | undefined;

  install(): void {
    logger.useStackShaper((stack) => this.shorten(stack));
    lifecycleExtensions.add({
      name: 'leyyo.log.LogStack',
      attach: () => {
        this._verify();
        logger.named('leyyo.log.LogStack').info('log stack shortcuts', { legend: this.legend() });
        return () => undefined;
      },
    });
  }

  addShortcut(letter: string, scope: string): this {
    const name = scope.startsWith('@') ? scope.slice(1) : scope;
    if (!this._isShortcut(letter, name)) {
      throw new DeveloperError(
        'leyyo.log.stack.invalid-shortcut',
        'A stack shortcut is one letter a-z for an npm scope other than leyyo',
        {
          letter,
          scope,
          hint: 'Stacks write a scope as #<letter>/; #_ is kept for @leyyo, and longer marks would not be short.',
          fix: "Give one lowercase letter and a scope name: logStack.addShortcut('m', 'mercedes').",
        },
      );
    }
    const taken = [...this._shortcuts].find(([l, s]) => l === letter || s === name);
    if (taken !== undefined) {
      throw new DeveloperError(
        'leyyo.log.stack.duplicate-shortcut',
        `#${taken[0]} already stands for @${taken[1]}`,
        {
          letter,
          scope: name,
          hint: 'A shortcut stands for one scope and a scope has one shortcut, so stacks read back without doubt.',
          fix: `Keep the shortcut #${taken[0]} for @${taken[1]}, or give @${name} a letter no other scope has.`,
        },
      );
    }
    this._shortcuts.set(letter, name);
    this._version += 1;
    return this;
  }

  addPrefix(prefix: string): this {
    if (prefix !== '' && !this._prefixes.includes(prefix)) {
      this._prefixes.push(prefix);
      this._version += 1;
    }
    return this;
  }

  setCompact(isCompact: boolean): this {
    if (this._isCompact !== undefined) {
      throw this._alreadySet('compact setting', 'setCompact');
    }
    this._isCompact = isCompact;
    this._version += 1;
    return this;
  }

  setStripDirs(dirs: readonly string[]): this {
    if (this._stripDirs !== undefined) {
      throw this._alreadySet('strip folders', 'setStripDirs');
    }
    const wrong = dirs.filter((dir) => !this._isStripDir(dir));
    if (wrong.length > 0) {
      throw new DeveloperError(
        'leyyo.log.stack.invalid-strip-dir',
        `Stack paths cannot drop ${wrong.map((dir) => `"${dir}"`).join(', ')}`,
        {
          dirs: wrong,
          hint: 'A strip folder is one folder name at the start of a path; bin is never dropped, its files are commands, not the package code.',
          fix: "Give single folder names other than bin: logStack.setStripDirs(['dist', 'src']).",
        },
      );
    }
    this._stripDirs = [...dirs];
    this._version += 1;
    return this;
  }

  legend(): string {
    return this._shortener().legend();
  }

  shorten(stack: string): string {
    return this._shortener().shorten(stack);
  }

  $testReset(): void {
    this._shortcuts.clear();
    this._prefixes.splice(0, this._prefixes.length, process.cwd());
    this._isCompact = undefined;
    this._stripDirs = undefined;
    this._version += 1;
  }

  /** The shortener of the settings in effect, built once per change. */
  private _shortener(): StackShortener {
    const settings = this._settings();
    const cached = this._cache;
    if (cached?.version === this._version && cached.settings === settings) {
      return cached.shortener;
    }
    const letters = new Map<string, string>(Object.entries(settings?.shortcuts ?? {}));
    for (const [letter, scope] of this._shortcuts) {
      letters.set(letter, scope);
    }
    const scopes = new Map<string, string>();
    for (const [letter, scope] of letters) {
      if (this._isShortcut(letter, scope)) {
        scopes.set(`@${scope}`, `#${letter}`);
      }
    }
    scopes.set('@leyyo', '#_');
    const prefixes = [...(settings?.prefixes ?? []), ...this._prefixes]
      .map((prefix) => (prefix.endsWith('/') ? prefix : `${prefix}/`))
      .sort((a, b) => b.length - a.length);
    const shortener = new StackShortener({
      prefixes: [...new Set(prefixes)],
      isCompact: this._isCompact ?? settings?.compact ?? true,
      scopes,
      stripDirs: this._stripDirs ??
        settings?.stripDirs?.filter((dir) => this._isStripDir(dir)) ?? ['dist', 'src'],
    });
    this._cache = { version: this._version, settings, shortener };
    return shortener;
  }

  /** Reports the shortcuts of the environment that are not a letter for a scope. */
  private _verify(): void {
    const wrong = Object.entries(this._settings()?.shortcuts ?? {}).filter(
      ([letter, scope]) => !this._isShortcut(letter, scope),
    );
    const wrongDirs = (this._settings()?.stripDirs ?? []).filter((dir) => !this._isStripDir(dir));
    if (wrongDirs.length > 0) {
      logger.named('leyyo.log.LogStack').warn('LOG_STACK_STRIP_DIRS entries skipped', {
        entries: wrongDirs,
      });
    }
    if (wrong.length > 0) {
      logger.named('leyyo.log.LogStack').warn('LOG_STACK_SHORTCUTS entries skipped', {
        entries: wrong.map(([letter, scope]) => `${letter}=${scope}`),
      });
    }
  }

  /** Whether `letter` may stand for the scope `scope` (without `@`): a-z, never for `leyyo`. */
  private _isShortcut(letter: string, scope: string): boolean {
    return SHORTCUT_LETTER.test(letter) && SCOPE_NAME.test(scope) && scope !== 'leyyo';
  }

  /** Whether `dir` may be dropped at the start of paths: one folder name, never `bin`. */
  private _isStripDir(dir: string): boolean {
    return STRIP_DIR.test(dir) && dir !== 'bin';
  }

  private _settings(): LogStackConfig | undefined {
    try {
      return config.isLoaded ? config.get(LogStackConfig) : undefined;
    } catch {
      return undefined;
    }
  }

  private _alreadySet(what: string, method: string): DeveloperError {
    return new DeveloperError(
      'leyyo.log.stack.already-set',
      `The stack ${what} can be set only once`,
      {
        setting: what,
        hint: 'Stack settings in code are set once, at the start, so a second call never silently replaces the first.',
        fix: `Call logStack.${method}(...) once, at the start of the application, and remove the other call.`,
      },
    );
  }
}

/** The stack shortening of the process. */
export const logStack: LogStack = new LogStackImpl();
