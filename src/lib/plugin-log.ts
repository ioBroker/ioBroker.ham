import { format, stripVTControlCharacters } from 'node:util';

/** The `Logger` class of Homebridge >= 1.0. Each plugin has a logger with a prefix, Homebridge mostly uses one without. */
export interface HomebridgeLoggerClass {
    prototype: {
        log(this: { prefix?: string }, level: string, message: string, ...parameters: unknown[]): void;
    };
    setDebugEnabled?(enabled?: boolean): void;
}

export type PluginLogLevel = 'debug' | 'info' | 'warn' | 'error';

function getLogLevel(level: string, hasPrefix: boolean): PluginLogLevel | null {
    switch (level) {
        case 'error':
            return 'error';
        case 'warn':
            return hasPrefix ? 'warn' : 'debug';
        case 'info':
        case 'success':
            return hasPrefix ? 'info' : null;
        default:
            return null;
    }
}

/**
 * Passes the messages of the plugins to `log`, except debug messages. They can contain something the user must do, e.g.
 * enter a code for the login. Of the messages without a prefix (from Homebridge itself) only errors, e.g. that a plugin
 * cannot be loaded, and warnings are passed. The warnings get the level debug, because in wrapper mode Homebridge writes
 * some at every start that do not matter there. They must not stay on the console: Homebridge writes them to stderr, and
 * js-controller can log recent output of stderr as error when the instance ends. Homebridge writes all other messages to
 * the console as before.
 *
 * Must be called before other modules of Homebridge are loaded, because the method is copied into every new logger with a
 * prefix and some are created when the modules are loaded.
 */
export function redirectPluginLog(
    loggerClass: HomebridgeLoggerClass,
    log: (level: PluginLogLevel, message: string) => void,
): void {
    const originalLog = loggerClass.prototype.log;
    loggerClass.prototype.log = function (level, message, ...parameters) {
        const logLevel = getLogLevel(level, !!this.prefix);
        if (logLevel) {
            const text = stripVTControlCharacters(format(message, ...parameters));
            log(logLevel, `[${this.prefix || 'Homebridge'}] ${text}`);
        } else {
            originalLog.call(this, level, message, ...parameters);
        }
    };
}
