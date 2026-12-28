'use strict';

const assert = require('node:assert');
const Module = require('node:module');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { installFakeWrapper } = require('./helpers');

const MAIN = path.join(__dirname, '..', '..', 'build', 'main.js');
const CORE = require.resolve('@iobroker/adapter-core');

/** Fake of the adapter class of js-controller, which needs a running js-controller */
class FakeAdapter extends EventEmitter {
    constructor(options) {
        super();
        this.options = options;
        this.namespace = `${options.name}.0`;
        this.config = {};
        this.FORBIDDEN_CHARS = /[^\w-]/g;
        this.timers = [];
        this.stopCalls = 0;
        this.log = { silly() {}, debug() {}, info() {}, warn() {}, error() {} };
    }
    async getForeignObjectAsync(id) {
        return { _id: id, native: structuredClone(this.config) };
    }
    async setForeignObjectAsync(id, obj) {
        this.saved = { id, native: obj.native };
    }
    async getDevicesAsync() {
        return [];
    }
    async subscribeStatesAsync() {}
    setTimeout(callback, ms) {
        this.timers.push({ callback, ms });
        return this.timers.length;
    }
    clearTimeout() {}
    stop() {
        this.stopCalls++;
    }
}

describe('Export for adapters that are based on this one (e.g. ham-wemo)', () => {
    const signals = ['SIGINT', 'SIGTERM', 'uncaughtException'];
    let realCore;
    let consoleLog;
    let listeners;
    let createHam;
    let FakeWrapper;
    let dataDir;

    beforeEach(() => {
        dataDir = mkdtempSync(path.join(tmpdir(), 'ham-main-'));
        ({ FakeWrapper } = installFakeWrapper());
        // the real module ends the process if there is no js-controller, so it must not be loaded
        realCore = require.cache[CORE];
        consoleLog = console.log;
        listeners = signals.map(signal => process.listeners(signal));
        const core = new Module(CORE);
        core.loaded = true;
        core.exports = { Adapter: FakeAdapter, getAbsoluteDefaultDataDir: () => dataDir, EXIT_CODES: {} };
        require.cache[CORE] = core;
        delete require.cache[MAIN];
        createHam = require(MAIN);
    });

    afterEach(() => {
        if (realCore) {
            require.cache[CORE] = realCore;
        } else {
            delete require.cache[CORE];
        }
        delete require.cache[MAIN];
        console.log = consoleLog;
        rmSync(dataDir, { recursive: true, force: true });
        signals.forEach((signal, i) => {
            process
                .listeners(signal)
                .filter(listener => !listeners[i].includes(listener))
                .forEach(listener => process.removeListener(signal, listener));
        });
    });

    async function start(adapter) {
        FakeWrapper.last = null;
        adapter.emit('ready');
        for (let i = 0; i < 100 && !FakeWrapper.last?.initialized; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.ok(FakeWrapper.last?.initialized, 'Homebridge was not started');
    }

    it('uses the name of the other adapter', () => {
        assert.strictEqual(createHam({ name: 'ham-seasons' }).options.name, 'ham-seasons');
    });

    it('accepts the name as string', () => {
        assert.strictEqual(createHam('ham-wemo').options.name, 'ham-wemo');
    });

    it('is the adapter ham without a name', () => {
        assert.strictEqual(createHam().options.name, 'ham');
        assert.strictEqual(createHam({}).options.name, 'ham');
        assert.strictEqual(createHam({ name: undefined }).options.name, 'ham');
    });

    it('stops the adapter after the time of `exitAfter`', async () => {
        const adapter = createHam({ name: 'ham-seasons', exitAfter: 12345 });
        assert.deepStrictEqual(adapter.options, { name: 'ham-seasons' });
        await start(adapter);
        await new Promise(resolve => setTimeout(resolve, 5));
        const timer = adapter.timers.find(({ ms }) => ms === 12345);
        assert.ok(timer);
        assert.strictEqual(adapter.stopCalls, 0);
        timer.callback();
        assert.strictEqual(adapter.stopCalls, 1);
    });

    it('does not stop the adapter without `exitAfter`', async () => {
        const adapter = createHam('ham-wemo');
        await start(adapter);
        await new Promise(resolve => setTimeout(resolve, 5));
        assert.deepStrictEqual(adapter.timers, []);
    });

    it('gives plugins the full time at shutdown if Homebridge needs time before it tells them', async () => {
        const adapter = createHam('ham-wemo');
        await start(adapter);
        let pluginsTold;
        FakeWrapper.last.finish = async () => {
            // blocks like the synchronous write of the accessory cache
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
            pluginsTold = performance.now();
        };
        await new Promise(resolve => adapter.emit('unload', resolve));
        const time = performance.now() - pluginsTold;
        // a timer can fire up to 1 ms early
        assert.ok(time >= 999, `only ${time} ms`);
    }).timeout(10000);

    it('stops also if the shutdown of Homebridge fails', async () => {
        const adapter = createHam('ham-wemo');
        await start(adapter);
        const warnings = [];
        adapter.log.warn = message => warnings.push(message);
        FakeWrapper.last.finish = async () => {
            throw new Error('broken');
        };
        await new Promise(resolve => adapter.emit('unload', resolve));
        assert.deepStrictEqual(warnings, ['Error while shutting down Homebridge: Error: broken']);
    });

    describe('if a plugin changed config.json', () => {
        const written = { platforms: [{ platform: 'Test', token: 'old', list: [1, 2] }] };
        const changed = { platforms: [{ platform: 'Test', token: 'new', list: [1] }] };

        async function startWithChange(options, wrapperConfig) {
            const adapter = createHam(options);
            const configDir = path.join(dataDir, adapter.namespace.replace('.', '_'));
            mkdirSync(configDir);
            writeFileSync(path.join(configDir, 'config.written.json'), JSON.stringify(written));
            writeFileSync(path.join(configDir, 'config.json'), JSON.stringify(changed));
            adapter.config = { libraries: 'keep', wrapperConfig };
            adapter.emit('ready');
            for (let i = 0; i < 100 && !adapter.saved; i++) {
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            await new Promise(resolve => setTimeout(resolve, 5));
            return adapter;
        }

        it('saves an object as object, because the settings dialog of the other adapter needs it', async () => {
            const adapter = await startWithChange('ham-wemo', written);
            assert.deepStrictEqual(adapter.saved, {
                id: 'system.adapter.ham-wemo.0',
                native: { libraries: 'keep', wrapperConfig: changed },
            });
        });

        it('saves a string as string', async () => {
            const adapter = await startWithChange('ham', JSON.stringify(written));
            assert.strictEqual(adapter.saved.native.wrapperConfig, JSON.stringify(changed, null, 2));
        });

        it('stops the adapter after `exitAfter`, although Homebridge is not started', async () => {
            const adapter = await startWithChange({ name: 'ham-seasons', exitAfter: 12345 }, written);
            assert.deepStrictEqual(
                adapter.timers.map(({ ms }) => ms),
                [12345],
            );
        });
    });
});
