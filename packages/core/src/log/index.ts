// A small leveled logger. The core never reads its environment: the host sets the level (and,
// optionally, where lines go) with configureLog. See docs/app-family.md § Layers.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'none';

/** Where log lines go. The default writes to the console with a timestamp and tag prefix. */
export type LogSink = (level: Exclude<LogLevel, 'none'>, tag: string, args: unknown[]) => void;

const PRIORITY: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3, none: 99 };

const consoleSink: LogSink = (level, tag, args) => {
  const timestamp = new Date().toISOString().slice(11, 23);
  console[level](`[${timestamp}] [${tag}]`, ...args);
};

let currentLevel: LogLevel = 'warn';
let sink: LogSink = consoleSink;

/** Set the level and, optionally, the sink. Applies to every logger, including ones made earlier. */
export function configureLog(options: { level?: LogLevel; sink?: LogSink }): void {
  if (options.level && PRIORITY[options.level] !== undefined) currentLevel = options.level;
  if (options.sink) sink = options.sink;
}

export function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === 'string' && value in PRIORITY;
}

function shouldLog(level: LogLevel): boolean {
  return PRIORITY[level] >= PRIORITY[currentLevel];
}

/** Create a logger for a specific module or component. */
export function createLogger(tag: string) {
  const emit = (level: Exclude<LogLevel, 'none'>, args: unknown[]) => { if (shouldLog(level)) sink(level, tag, args); };
  return {
    debug: (...args: unknown[]) => emit('debug', args),
    info: (...args: unknown[]) => emit('info', args),
    warn: (...args: unknown[]) => emit('warn', args),
    error: (...args: unknown[]) => emit('error', args),
    /** Log with an explicit level. */
    log(level: LogLevel, ...args: unknown[]) { if (level !== 'none') emit(level, args); },
    /** Time an async operation (logged at debug). */
    async time<T>(label: string, fn: () => Promise<T>): Promise<T> {
      if (!shouldLog('debug')) return fn();
      const start = performance.now();
      emit('debug', [`${label} started`]);
      try {
        const result = await fn();
        emit('debug', [`${label} completed in ${(performance.now() - start).toFixed(1)}ms`]);
        return result;
      } catch (e) {
        emit('error', [`${label} failed after ${(performance.now() - start).toFixed(1)}ms`, e]);
        throw e;
      }
    },
  };
}

export type Logger = ReturnType<typeof createLogger>;

/** The core's own loggers. Apps add theirs alongside (web: `$lib/logger`). */
export const log = {
  data: createLogger('Data'),
};
