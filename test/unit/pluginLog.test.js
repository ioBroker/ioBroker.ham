'use strict';

const assert = require('node:assert');
const { requireBuild, createHandlerConfig } = require('./helpers');

const { redirectPluginInfo } = requireBuild('lib/plugin-log.js');
const { WrapperHandler } = requireBuild('lib/wrapper-handler.js');
const { Logger } = require('homebridge-plugin-wrapper/homebridge/dist/logger.js');

describe('Log messages of the plugins (with the Logger of Homebridge)', () => {
    const originals = { homebridgeLog: Logger.prototype.log, log: console.log, error: console.error };
    let infos;
    let consoleMessages;

    beforeEach(() => {
        infos = [];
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

    it('passes info messages of a plugin with its prefix and without colors', () => {
        redirectPluginInfo(Logger, message => infos.push(message));
        const log = Logger.withPrefix('Ecobee');
        capture(() => {
            log('Code: %s', 'abcd');
            log.info('\u001b[32mEnter the code\u001b[39m');
            log.success('Done');
            log.log('info', 'Level as parameter');
        });
        assert.deepStrictEqual(infos, [
            '[Ecobee] Code: abcd',
            '[Ecobee] Enter the code',
            '[Ecobee] Done',
            '[Ecobee] Level as parameter',
        ]);
        assert.deepStrictEqual(consoleMessages, []);
    });

    it('leaves other levels and the messages of Homebridge on the console', () => {
        redirectPluginInfo(Logger, message => infos.push(message));
        Logger.setDebugEnabled(true);
        const log = Logger.withPrefix('Ecobee');
        capture(() => {
            log.debug('debug message');
            log.warn('warning');
            log.error('error');
            Logger.internal.info('from Homebridge');
        });
        assert.deepStrictEqual(infos, []);
        assert.deepStrictEqual(
            consoleMessages.map(([method]) => method),
            ['log', 'error', 'error', 'log'],
        );
        assert.match(consoleMessages[0][1], /\[Ecobee\].*debug message/);
        assert.match(consoleMessages[3][1], /from Homebridge/);
    });

    it('is used in wrapper mode', () => {
        const { config, calls } = createHandlerConfig();
        new WrapperHandler().init(config);
        capture(() => Logger.withPrefix('Ecobee').info('Enter the code'));
        assert.deepStrictEqual(
            calls.log.filter(({ level }) => level === 'pluginInfo'),
            [{ level: 'pluginInfo', message: '[Ecobee] Enter the code' }],
        );
    });
});
