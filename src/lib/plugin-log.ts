import { format, stripVTControlCharacters } from 'node:util';

/** The `Logger` class of Homebridge >= 1.0. Each plugin has a logger with a prefix, Homebridge mostly uses one without. */
export interface HomebridgeLoggerClass {
    prototype: {
        log(this: { prefix?: string }, level: string, message: string, ...parameters: unknown[]): void;
    };
    setDebugEnabled?(enabled?: boolean): void;
}

/**
 * Passes the info messages of the plugins to `logInfo`. They can contain something the user must do, e.g. enter a code
 * for the login. Homebridge writes all other messages to the console as before.
 *
 * Must be called before the plugins are loaded, because Homebridge copies the method into the logger of each plugin.
 */
export function redirectPluginInfo(loggerClass: HomebridgeLoggerClass, logInfo: (message: string) => void): void {
    const originalLog = loggerClass.prototype.log;
    loggerClass.prototype.log = function (level, message, ...parameters) {
        if (this.prefix && (level === 'info' || level === 'success')) {
            logInfo(`[${this.prefix}] ${stripVTControlCharacters(format(message, ...parameters))}`);
        } else {
            originalLog.call(this, level, message, ...parameters);
        }
    };
}
