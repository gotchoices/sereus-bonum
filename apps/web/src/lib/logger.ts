// Logging. The leveled logger lives in @bonum/core; the web app sets its level from the environment
// and adds its own categories. Enable via: VITE_LOG_LEVEL=debug (or info, warn, error, none).
import { configureLog, createLogger, isLogLevel, log as coreLog } from '@bonum/core/log';

export { createLogger };
export type { LogLevel } from '@bonum/core/log';

const envLevel = import.meta.env.VITE_LOG_LEVEL;
// Default: everything in dev, warnings and errors in production.
configureLog({ level: isLogLevel(envLevel) ? envLevel : import.meta.env.DEV ? 'debug' : 'warn' });

// Pre-configured loggers. `data` is the core's, so engine and app lines share one tag.
export const log = {
  app: createLogger('App'),
  data: coreLog.data,
  sqlite: createLogger('SQLite'),
  entities: createLogger('Entities'),
  vbs: createLogger('VBS'),
  ui: createLogger('UI'),
};
