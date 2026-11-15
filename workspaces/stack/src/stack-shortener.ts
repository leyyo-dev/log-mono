/** How stack paths are shortened. */
export interface StackSettings {
  /** Path prefixes of the project, longest first, each ending with `/`; `~/` stands for them. */
  readonly prefixes: readonly string[];
  /** `node_modules/` → `$/`. */
  readonly isCompact: boolean;
  /** npm scopes with their tags: `@mercedes` → `#m`, `@leyyo` → `#_`. */
  readonly scopes: ReadonlyMap<string, string>;
  /** Folders dropped at the start of the project's paths and of the scoped packages' paths. */
  readonly stripDirs: readonly string[];
}

const TTL_MS = 10 * 60_000;
const MAX_PATHS = 5000;
// `[^(]*\(` stops at the first `(` in one way; `.*?\(` tried every `(` of a line again, so a long
// line with many `(` (an error message that echoes a value) took quadratic time (ReDoS).
const FRAME_WITH_NAME = /^(\s*at [^(]*\()(.+?)(:\d+:\d+)?(\))$/;
const FRAME_BARE = /^(\s*at )(.+?)(:\d+:\d+)?$/;
const EXTENSION = /\.(?:[cm]?[jt]s)$/;

/**
 * Shortens the paths of stack frames and drops Node's internal frames; the shortened paths are
 * kept for 10 minutes (at most 5000), since a process has only so many files.
 */
export class StackShortener {
  private readonly _settings: StackSettings;
  private readonly _paths = new Map<string, { readonly short: string; readonly expires: number }>();

  /** Shortens with these settings. */
  constructor(settings: StackSettings) {
    this._settings = settings;
  }

  /** The stack with every frame's path shortened and without `node:internal` frames. */
  shorten(stack: string): string {
    return stack
      .split('\n')
      .filter((line) => !line.includes('node:internal/'))
      .map((line) => this._frame(line))
      .join('\n');
  }

  /** What the shortcuts stand for, for a line at startup: `~=/srv/app/, $=node_modules, #m=@mercedes`. */
  legend(): string {
    const { prefixes, isCompact, scopes } = this._settings;
    const parts: string[] = [];
    if (prefixes.length > 0) {
      parts.push(`~=${prefixes.join('|')}`);
    }
    if (isCompact) {
      parts.push('$=node_modules');
    }
    for (const [scope, tag] of scopes) {
      parts.push(`${tag}=${scope}`);
    }
    return parts.join(', ');
  }

  private _frame(line: string): string {
    const match = FRAME_WITH_NAME.exec(line) ?? FRAME_BARE.exec(line);
    if (match === null) {
      return line;
    }
    const [, head = '', path = '', position = '', tail = ''] = match;
    return `${head}${this._path(path)}${position}${tail}`;
  }

  private _path(path: string): string {
    const now = Date.now();
    const known = this._paths.get(path);
    if (known !== undefined && known.expires > now) {
      return known.short;
    }
    const short = this._shortenPath(path);
    this._paths.delete(path);
    this._paths.set(path, { short, expires: now + TTL_MS });
    if (this._paths.size > MAX_PATHS) {
      const oldest = this._paths.keys().next();
      if (oldest.done !== true) {
        this._paths.delete(oldest.value);
      }
    }
    return short;
  }

  /** `/srv/app/node_modules/@mercedes/api/dist/orders/x.js` → `$/#m/api/orders/x`. */
  private _shortenPath(path: string): string {
    const settings = this._settings;
    let rest = path.startsWith('file://') ? path.slice('file://'.length) : path;
    let isOwn = false;
    for (const prefix of settings.prefixes) {
      if (rest.startsWith(prefix)) {
        rest = rest.slice(prefix.length);
        isOwn = true;
        break;
      }
    }
    const parts = rest.split('/');
    const lastModules = parts.lastIndexOf('node_modules');
    if (lastModules >= 0) {
      isOwn = false;
    }
    for (let index = 0; index < parts.length; index += 1) {
      const tag =
        parts[index - 1] === 'node_modules' ? settings.scopes.get(parts[index] ?? '') : undefined;
      if (tag !== undefined) {
        parts[index] = tag;
      }
    }
    // The file's own package: right after the last node_modules (two parts for a scope).
    const scopePart = lastModules >= 0 ? parts[lastModules + 1] : undefined;
    const isScoped = scopePart?.startsWith('#') === true;
    const stripAt = isOwn ? 0 : isScoped ? lastModules + 3 : -1;
    if (
      stripAt >= 0 &&
      parts.length > stripAt + 1 &&
      settings.stripDirs.includes(parts[stripAt] ?? '')
    ) {
      parts.splice(stripAt, 1);
    }
    if (isOwn || isScoped) {
      parts[parts.length - 1] = (parts[parts.length - 1] ?? '').replace(EXTENSION, '');
    }
    if (settings.isCompact) {
      for (let index = 0; index < parts.length; index += 1) {
        if (parts[index] === 'node_modules') {
          parts[index] = '$';
        }
      }
    }
    const short = parts.join('/');
    return isOwn ? `~/${short}` : short;
  }
}
