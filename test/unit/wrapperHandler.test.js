'use strict';

const assert = require('node:assert');
const { requireBuild, createLamp, createHandlerConfig, createManualTimers, waitFor, flush, FakeWrapper } = require('./helpers');

const { WrapperHandler } = requireBuild('lib/wrapper-handler.js');
const { HapTypes } = require('./helpers').installFakeWrapper();

/** Starts a handler with a lamp and waits until its objects are created */
async function startWithLamp(overrides) {
    const { config, calls } = createHandlerConfig(overrides);
    const handler = new WrapperHandler();
    handler.init(config);
    handler.start();
    const wrapper = FakeWrapper.last;
    const lamp = createLamp(HapTypes);
    wrapper.emit('addAccessory', lamp);
    await waitFor(() => calls.updateState.length >= (config.ignoreInfoAccessoryServices ? 2 : 4));
    await flush();
    return { handler, wrapper, lamp, calls, config };
}

function setValue(handler, id, value) {
    return new Promise(resolve => {
        void handler.setValueForCharId(id, value, (err, val) => resolve({ err, val }));
    });
}

describe('WrapperHandler', () => {
    it('passes the options to the wrapper without the timers', () => {
        const { config } = createHandlerConfig({ wrapperConfig: { platforms: [] }, customPluginPath: '/opt/iobroker/node_modules/iobroker.ham/node_modules' });
        const handler = new WrapperHandler();
        handler.init(config);
        const options = FakeWrapper.last.options;
        assert.strictEqual(options.timers, undefined);
        assert.deepStrictEqual(options.wrapperConfig, { platforms: [] });
        assert.strictEqual(options.homebridgeConfigPath, config.homebridgeConfigPath);
        assert.strictEqual(options.customPluginPath, '/opt/iobroker/node_modules/iobroker.ham/node_modules');
        assert.strictEqual(FakeWrapper.last.initialized, false);
        handler.start();
        assert.strictEqual(FakeWrapper.last.initialized, true);
    });

    it('passes an empty config to the wrapper if there is none', () => {
        const { config } = createHandlerConfig();
        new WrapperHandler().init(config);
        assert.deepStrictEqual(FakeWrapper.last.options.wrapperConfig, {});
    });

    it('creates device, channels and states for a new accessory', async () => {
        const { calls } = await startWithLamp();
        assert.deepStrictEqual(calls.updateDev, [['Lamp', 'Lamp', 5, 'lamp-uuid']]);
        assert.deepStrictEqual(
            calls.updateChannel.map(c => c.slice(0, 3)),
            [
                ['Lamp', 'Accessory-Information', 'Accessory Information'],
                ['Lamp', 'Lamp', 'Lamp'],
            ],
        );
        const states = calls.updateState.map(([dev, ch, st, name, value, common]) => ({
            id: `${dev}.${ch}.${st}`,
            name,
            value,
            role: common.role,
            type: common.type,
        }));
        assert.deepStrictEqual(states, [
            { id: 'Lamp.Accessory-Information.Manufacturer', name: 'Manufacturer', value: 'ACME', role: 'text', type: 'string' },
            { id: 'Lamp.Accessory-Information.Identify', name: 'Identify', value: false, role: 'button', type: 'boolean' },
            { id: 'Lamp.Lamp.On', name: 'On', value: false, role: 'switch', type: 'boolean' },
            { id: 'Lamp.Lamp.Brightness', name: 'Brightness', value: 50, role: 'level.brightness', type: 'number' },
        ]);
    });

    it('skips the Accessory-Information service if configured', async () => {
        const { calls, wrapper, lamp } = await startWithLamp({ ignoreInfoAccessoryServices: true });
        assert.deepStrictEqual(
            calls.updateChannel.map(c => c[1]),
            ['Lamp'],
        );
        wrapper.emit('characteristic-value-change', {
            accessory: lamp,
            service: lamp.services[0],
            characteristic: lamp.services[0].characteristics[0],
            oldValue: 'ACME',
            newValue: 'Other',
        });
        await flush();
        assert.deepStrictEqual(calls.setState, []);
    });

    it('treats an updated accessory like a new one', async () => {
        const { calls, wrapper, lamp } = await startWithLamp();
        wrapper.emit('updateAccessory', lamp);
        await waitFor(() => calls.updateDev.length === 2);
        assert.deepStrictEqual(calls.updateDev[1], ['Lamp', 'Lamp', 5, 'lamp-uuid']);
    });

    it('handles external accessories', async () => {
        const { calls, wrapper } = await startWithLamp();
        wrapper.emit('addExternalAccessory', createLamp(HapTypes, 'cam-uuid', 'Camera'));
        await waitFor(() => calls.updateDev.length === 2);
        assert.deepStrictEqual(calls.updateDev[1], ['Camera', 'Camera', 5, 'cam-uuid']);
    });

    it('gives two accessories with the same name different IDs', async () => {
        const { calls, wrapper } = await startWithLamp();
        wrapper.emit('addAccessory', createLamp(HapTypes, 'lamp-2', 'Lamp'));
        await waitFor(() => calls.updateDev.length === 2);
        assert.strictEqual(calls.updateDev[1][0], 'Lamp-lamp-2');
    });

    it('keeps the ID of a known accessory registered at start', async () => {
        const { config, calls } = createHandlerConfig();
        const handler = new WrapperHandler();
        handler.init(config);
        handler.registerExistingAccessory('lamp-2', 'Lamp');
        FakeWrapper.last.emit('addAccessory', createLamp(HapTypes, 'lamp-1', 'Lamp'));
        FakeWrapper.last.emit('addAccessory', createLamp(HapTypes, 'lamp-2', 'Lamp'));
        await waitFor(() => calls.updateDev.length === 2);
        assert.deepStrictEqual(
            calls.updateDev.map(d => d[0]),
            ['Lamp-lamp-1', 'Lamp'],
        );
    });

    it('writes changed values', async () => {
        const { calls, wrapper, lamp } = await startWithLamp();
        const service = lamp.services[1];
        wrapper.emit('characteristic-value-change', {
            accessory: lamp,
            service,
            characteristic: service.characteristics[0],
            oldValue: false,
            newValue: true,
        });
        await flush();
        assert.deepStrictEqual(calls.setState, [['Lamp', 'Lamp', 'On', true]]);
    });

    it('writes null if a value disappears and ignores undefined values', async () => {
        const { calls, wrapper, lamp } = await startWithLamp();
        const service = lamp.services[1];
        const characteristic = service.characteristics[1];
        wrapper.emit('characteristic-value-change', { accessory: lamp, service, characteristic, oldValue: 50, newValue: undefined });
        wrapper.emit('characteristic-value-change', { accessory: lamp, service, characteristic, oldValue: undefined, newValue: undefined });
        await flush();
        assert.deepStrictEqual(calls.setState, [['Lamp', 'Lamp', 'Brightness', null]]);
    });

    it('sets the value of a writable characteristic and polls the service', async () => {
        const { handler, wrapper, lamp } = await startWithLamp();
        const result = await setValue(handler, 'Lamp.Lamp.On', true);
        assert.deepStrictEqual(result, { err: null, val: undefined });
        assert.deepStrictEqual(lamp.services[1].characteristics[0].setValues, [true]);
        await flush();
        assert.strictEqual(wrapper.polled.length, 1);
        assert.strictEqual(wrapper.polled[0].service, lamp.services[1]);
    });

    it('polls after a write only when the plugin has processed it', async () => {
        const { handler, wrapper, lamp } = await startWithLamp();
        const on = lamp.services[1].characteristics[0];
        let finishWrite;
        on.setting = new Promise(resolve => (finishWrite = resolve));
        const written = setValue(handler, 'Lamp.Lamp.On', true);
        await flush();
        assert.strictEqual(wrapper.polled.length, 0);
        finishWrite();
        await written;
        await flush();
        assert.strictEqual(wrapper.polled.length, 1);
    });

    it('polls once after the last of several writes', async () => {
        const { handler, wrapper, lamp } = await startWithLamp();
        const on = lamp.services[1].characteristics[0];
        const finish = [];
        on.setting = new Promise(resolve => finish.push(resolve));
        const first = setValue(handler, 'Lamp.Lamp.On', true);
        on.setting = new Promise(resolve => finish.push(resolve));
        const second = setValue(handler, 'Lamp.Lamp.On', false);
        finish[0]();
        await first;
        await flush();
        assert.strictEqual(wrapper.polled.length, 0);
        finish[1]();
        await second;
        await flush();
        assert.strictEqual(wrapper.polled.length, 1);
    });

    it('polls after the last write that finishes, also if it is an older one', async () => {
        const { handler, wrapper, lamp } = await startWithLamp();
        const on = lamp.services[1].characteristics[0];
        const finish = [];
        on.setting = new Promise(resolve => finish.push(resolve));
        const first = setValue(handler, 'Lamp.Lamp.On', true);
        on.setting = new Promise(resolve => finish.push(resolve));
        const second = setValue(handler, 'Lamp.Lamp.On', false);
        finish[1]();
        await second;
        await flush();
        assert.strictEqual(wrapper.polled.length, 0);
        finish[0]();
        await first;
        await flush();
        assert.strictEqual(wrapper.polled.length, 1);
    });

    it('polls after a write although an older one was never answered', async () => {
        const timers = createManualTimers();
        const { handler, wrapper, lamp, config } = await startWithLamp();
        config.timers = timers;
        const on = lamp.services[1].characteristics[0];
        on.setting = new Promise(() => {});
        void setValue(handler, 'Lamp.Lamp.On', true);
        assert.deepStrictEqual(timers.pending.map(t => t.ms), [10000]);
        timers.tick();
        await flush();
        assert.strictEqual(wrapper.polled.length, 1);
        on.setting = null;
        await setValue(handler, 'Lamp.Lamp.On', false);
        await flush();
        assert.strictEqual(wrapper.polled.length, 2);
        assert.strictEqual(timers.pending.length, 0);
    });

    it('does not poll after a write if the handler ended or the accessory was removed or replaced', async () => {
        const replaceLamp = async c => {
            c.wrapper.emit('addAccessory', createLamp(HapTypes));
            await waitFor(() => c.handler.knownAccessories[c.lamp.UUID] !== c.lamp);
        };
        for (const stop of [c => c.handler.end(), c => c.wrapper.emit('removeAccessory', c.lamp), replaceLamp]) {
            const { handler, wrapper, lamp } = await startWithLamp();
            const on = lamp.services[1].characteristics[0];
            let finishWrite;
            on.setting = new Promise(resolve => (finishWrite = resolve));
            const written = setValue(handler, 'Lamp.Lamp.On', true);
            await stop({ handler, wrapper, lamp });
            finishWrite();
            await written;
            await flush();
            assert.strictEqual(wrapper.polled.length, 0);
        }
    });

    it('polls the real value after a failed write', async () => {
        const { handler, wrapper, lamp } = await startWithLamp();
        lamp.services[1].characteristics[0].setting = Promise.reject(-70402);
        assert.strictEqual((await setValue(handler, 'Lamp.Lamp.On', true)).err, -70402);
        await flush();
        assert.strictEqual(wrapper.polled.length, 1);
    });

    it('restores the value of the device after a rejected write, also if it cannot be read', async () => {
        const { handler, lamp, calls } = await startWithLamp();
        const on = lamp.services[1].characteristics[0];
        on.getValueError = new Error('offline');
        on.value = false;
        calls.setState.length = 0;
        on.setting = Promise.reject(-70402);
        await setValue(handler, 'Lamp.Lamp.On', true);
        await flush();
        assert.deepStrictEqual(calls.setState[0], ['Lamp', 'Lamp', 'On', false]);
    });

    it('does not restore the value if a newer write of the characteristic is running', async () => {
        const { handler, lamp, calls } = await startWithLamp();
        const on = lamp.services[1].characteristics[0];
        on.value = false;
        calls.setState.length = 0;
        on.setting = Promise.reject(-70402);
        const first = setValue(handler, 'Lamp.Lamp.On', true);
        on.setting = new Promise(() => {});
        void setValue(handler, 'Lamp.Lamp.On', true);
        await first;
        await flush();
        assert.deepStrictEqual(calls.setState, []);
    });

    it('does not write an unknown value after a rejected write', async () => {
        const { handler, lamp, calls } = await startWithLamp();
        const on = lamp.services[1].characteristics[0];
        on.getValueError = new Error('offline');
        on.value = null;
        calls.setState.length = 0;
        on.setting = Promise.reject(-70402);
        await setValue(handler, 'Lamp.Lamp.On', true);
        await flush();
        assert.ok(!calls.setState.some(c => c[2] === 'On'));
    });

    it('does not set read-only characteristics', async () => {
        const { handler, lamp } = await startWithLamp();
        const result = await setValue(handler, 'Lamp.Accessory-Information.Manufacturer', 'X');
        assert.match(String(result.err), /not available for setValue \(Accessory exists: unknown\)/);
        assert.deepStrictEqual(lamp.services[0].characteristics[0].setValues, []);
    });

    it('reports a service or characteristic that does not exist anymore', async () => {
        const { handler, lamp } = await startWithLamp();
        const bulb = lamp.services[1];
        bulb.characteristics = bulb.characteristics.filter(c => c.displayName !== 'Brightness');
        assert.match(String((await setValue(handler, 'Lamp.Lamp.Brightness', 10)).err), /Characteristic to set id .* not existing anymore/);
        lamp.services = [lamp.services[0]];
        assert.match(String((await setValue(handler, 'Lamp.Lamp.On', true)).err), /Service to set id .* not existing anymore/);
    });

    it('cannot set values of a removed accessory', async () => {
        const { handler, wrapper, lamp } = await startWithLamp();
        wrapper.emit('removeAccessory', lamp);
        const result = await setValue(handler, 'Lamp.Lamp.On', true);
        assert.match(String(result.err), /Accessory exists: false/);
    });

    it('stops processing on end()', async () => {
        const { config, calls } = createHandlerConfig();
        const handler = new WrapperHandler();
        handler.init(config);
        FakeWrapper.last.emit('addAccessory', createLamp(HapTypes));
        handler.end();
        await flush();
        assert.strictEqual(FakeWrapper.last.finished, true);
        assert.deepStrictEqual(calls.updateDev, []);
    });

    it('end() resolves when the wrapper has finished and finishes it only once', async () => {
        const { handler, wrapper } = await startWithLamp();
        let finish;
        wrapper.finishing = new Promise(resolve => (finish = resolve));
        let ended = false;
        const first = handler.end().then(() => (ended = true));
        const second = handler.end();
        await flush();
        assert.strictEqual(ended, false);
        finish();
        await Promise.all([first, second]);
        assert.strictEqual(wrapper.finishCalls, 1);
    });

    it('listens only once for warnings if an accessory is updated', async () => {
        const { wrapper, lamp, calls } = await startWithLamp();
        const count = calls.updateState.length;
        wrapper.emit('updateAccessory', lamp);
        await waitFor(() => calls.updateState.length >= 2 * count);
        assert.strictEqual(lamp.services[1].characteristics[0].listeners['characteristic-warning'].length, 1);
    });

    it('logs an error while writing a changed value', async () => {
        const { wrapper, lamp, calls, config } = await startWithLamp();
        config.setState = () => Promise.reject(new Error('no database'));
        const service = lamp.services[1];
        wrapper.emit('characteristic-value-change', {
            accessory: lamp,
            service,
            characteristic: service.characteristics[0],
            newValue: true,
        });
        await flush();
        assert.ok(calls.log.some(l => l.level === 'warn' && /changed value: Error: no database/.test(l.message)));
    });

    it('does not start after end()', async () => {
        const { config } = createHandlerConfig();
        const handler = new WrapperHandler();
        handler.init(config);
        await handler.end();
        handler.start();
        assert.ok(!FakeWrapper.last.initialized);
    });

    it('end() without init does not throw (unload before ready)', async () => {
        await new WrapperHandler().end();
    });

    it('reports that Homebridge cannot start', () => {
        const { config, calls } = createHandlerConfig();
        new WrapperHandler().init(config);
        const err = new Error('port in use');
        FakeWrapper.last.emit('error', err);
        assert.deepStrictEqual(calls.startFailed, [err]);
    });
});
