import { env } from '../config/env.js';

const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

function currentLevel() {
  return LEVELS[env.logLevel] ?? LEVELS.info;
}

function writeLog(level, event, details = {}) {
  if (LEVELS[level] < currentLevel()) {
    return;
  }

  const entry = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...details,
  };

  const line = JSON.stringify(entry);
  if (level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export const logger = {
  debug: (event, details) => writeLog('debug', event, details),
  info: (event, details) => writeLog('info', event, details),
  warn: (event, details) => writeLog('warn', event, details),
  error: (event, details) => writeLog('error', event, details),
};
