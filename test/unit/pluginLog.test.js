'use strict';

const assert = require('node:assert');
const { requireBuild, createHandlerConfig } = require('./helpers');

const { redirectPluginLog } = requireBuild('lib/plugin-log.js');
const { WrapperHandler } = requireBuild('lib/wrapper-handler.js');
const { Logger } = require('homebridge-plugin-wrapper/homebridge/dist/logger.js');

describe('Log messages of the plugins (with the Logger of Homebridge)', () => {
    const originals = { homebridgeLog: Logger.prototype.log, log: console.log, error: console.error };
    let messages;
    let consoleMessages;

    beforeEach(() => {
        messages = [];
        consoleMessages = [];
        Logger.loggerCache.clear();
    });

    afterEach(() => {
        Logger.prototype.log = originals.homebridgeLog;
        Logger.setDebugEnabled(false);
        Logger.loggerCache.clear();
    });

    /** mocha needs the console, so it is only replaced while the logger is called */
    function capture(callback) {
        console.log = message => consoleMessages.push(['log', message]);
        console.error = message => consoleMessages.push(['error', message]);
        try {
            callback();
        } finally {
            console.log = originals.log;
            console.error = originals.error;
        }
    }

    it('passes the messages of a plugin with its prefix and without colors', () => {
        redirectPluginLog(Logger, (level, message) => messages.push([level, message]));
        const log = Logger.withPrefix('Ecobee');
        capture(() => {
            log('Code: %s', 'abcd');
            log.info('\u001b[32mEnter the code\u001b[39m');
            log.success('Done');
            log.log('info', 'Level as parameter');
            log.warn('Login expired');
            log.error('Failed: %s', 'timeout');
        });
        assert.deepStrictEqual(messages, [
            ['info', '[Ecobee] Code: abcd'],
            ['info', '[Ecobee] Enter the code'],
            ['info', '[Ecobee] Done'],
            ['info', '[Ecobee] Level as parameter'],
            ['warn', '[Ecobee] Login expired'],
            ['error', '[Ecobee] Failed: timeout'],
        ]);
        assert.deepStrictEqual(consoleMessages, []);
    });

    it('passes errors of Homebridge itself, and its warnings with level debug', () => {
        redirectPluginLog(Logger, (level, message) => messages.push([level, message]));
        capture(() => {
            Logger.internal.info('Loaded plugin');
            Logger.internal.warn('Old version');
            Logger.internal.error('Cannot load plugin');
        });
        assert.deepStrictEqual(messages, [
            ['debug', '[Homebridge] Old version'],
            ['error', '[Homebridge] Cannot load plugin'],
        ]);
        assert.strictEqual(consoleMessages.length, 1);
        assert.strictEqual(consoleMessages[0][0], 'log');
        assert.match(consoleMessages[0][1], /Loaded plugin/);
    });

    it('leaves debug messages on the console', () => {
        redirectPluginLog(Logger, (level, message) => messages.push([level, message]));
        const log = Logger.withPrefix('Ecobee');
        capture(() => {
            log.debug('not enabled');
            Logger.setDebugEnabled(true);
            log.debug('debug message');
        });
        assert.deepStrictEqual(messages, []);
        assert.strictEqual(consoleMessages.length, 1);
        assert.match(consoleMessages[0][1], /\[Ecobee\].*debug message/);
    });

    it('is used in wrapper mode', () => {
        const { config, calls } = createHandlerConfig();
        new WrapperHandler().init(config);
        capture(() => Logger.withPrefix('Ecobee').info('Enter the code'));
        assert.deepStrictEqual(calls.pluginLog, [['info', '[Ecobee] Enter the code']]);
    });
});
