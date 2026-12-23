'use strict';

const assert = require('node:assert');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { requireBuild } = require('./helpers');

const { forgetWrittenConfig, mergePluginChanges, rememberWrittenConfig } = requireBuild('lib/plugin-config-changes.js');

const ring = { platform: 'Ring', name: 'Ring', refreshToken: 'old', options: { hideAlarm: true } };
const hue = { platform: 'Hue', name: 'Hue', users: { bridge1: 'a' } };

describe('Changes of plugins in config.json', () => {
    let dir;

    /** Simulates a run of the adapter: it writes `written`, then a plugin changes the file to `current` */
    function run(written, current) {
        const file = path.join(dir, 'config.json');
        writeFileSync(file, JSON.stringify(written));
        rememberWrittenConfig(dir);
        writeFileSync(file, typeof current === 'string' ? current : JSON.stringify(current));
    }

    beforeEach(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), 'ham-config-'));
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('returns null without files of a former run and without changes', () => {
        assert.strictEqual(mergePluginChanges(dir, { platforms: [ring] }), null);
        run({ platforms: [ring] }, { platforms: [ring] });
        assert.strictEqual(mergePluginChanges(dir, { platforms: [{ ...ring, refreshToken: 'user' }] }), null);
    });

    it('takes over changed and added values and does not modify the given configuration', () => {
        const config = { platforms: [hue, ring] };
        run(config, {
            platforms: [
                { ...hue, users: { bridge1: 'a', bridge2: 'b' } },
                { ...ring, refreshToken: 'new' },
            ],
        });
        assert.deepStrictEqual(mergePluginChanges(dir, config), {
            platforms: [
                { ...hue, users: { bridge1: 'a', bridge2: 'b' } },
                { ...ring, refreshToken: 'new' },
            ],
        });
        assert.strictEqual(config.platforms[1].refreshToken, 'old');
    });

    it('keeps settings that are not in the written file', () => {
        // the wrapper removes the child bridge settings and adds an own bridge section
        const bridge = { name: 'Homebridge-Wrapper-Bridge' };
        const config = { platforms: [{ ...ring, _bridge: { port: 1 } }], ports: { start: 1 } };
        run({ bridge, platforms: [ring] }, { bridge, platforms: [{ ...ring, refreshToken: 'new' }] });
        assert.deepStrictEqual(mergePluginChanges(dir, config), {
            platforms: [{ ...ring, refreshToken: 'new', _bridge: { port: 1 } }],
            ports: { start: 1 },
        });
    });

    it('prefers changes of the user', () => {
        run({ platforms: [ring] }, { platforms: [{ ...ring, refreshToken: 'new' }] });
        assert.strictEqual(mergePluginChanges(dir, { platforms: [{ ...ring, refreshToken: 'user' }] }), null);
    });

    it('finds an entry that the user renamed', () => {
        run({ platforms: [hue, ring] }, { platforms: [hue, { ...ring, refreshToken: 'new' }] });
        assert.deepStrictEqual(mergePluginChanges(dir, { platforms: [hue, { ...ring, name: 'Door' }] }), {
            platforms: [hue, { ...ring, name: 'Door', refreshToken: 'new' }],
        });
    });

    it('ignores entries that cannot be distinguished', () => {
        const [first, second] = ['1', '2'].map(host => ({ platform: 'TV', host }));
        run({ platforms: [first, second] }, { platforms: [{ ...first, key: 'new' }, second] });
        const edited = [{ ...first, volume: 5 }, second];
        assert.strictEqual(mergePluginChanges(dir, { platforms: [second] }), null);
        assert.strictEqual(mergePluginChanges(dir, { platforms: edited }), null);
    });

    it('ignores the changes of entries without a name, also if a plugin changed their order', () => {
        const [first, second] = ['1', '2'].map(host => ({ platform: 'TV', host, key: `old${host}` }));
        const config = { platforms: [first, second] };
        run(config, { platforms: [first, second].map(entry => ({ ...entry, key: 'new' })) });
        assert.strictEqual(mergePluginChanges(dir, config), null);
        run(config, { platforms: [second, first] });
        assert.strictEqual(mergePluginChanges(dir, config), null);
        assert.strictEqual(mergePluginChanges(dir, { platforms: [first] }), null);
    });

    it('takes over the changes of an entry with child bridge settings', () => {
        const withBridge = { ...ring, _bridge: { port: 1 }, debug: true };
        run({ platforms: [hue, ring] }, { platforms: [hue, { ...ring, refreshToken: 'new' }] });
        assert.deepStrictEqual(mergePluginChanges(dir, { platforms: [withBridge, hue] }), {
            platforms: [{ ...withBridge, refreshToken: 'new' }, hue],
        });
    });

    it('does not write values of a removed entry into the remaining one of the same plugin', () => {
        const second = { ...ring, name: 'Second' };
        run({ platforms: [ring, second] }, { platforms: [{ ...ring, refreshToken: 'new' }, second] });
        assert.strictEqual(mergePluginChanges(dir, { platforms: [second] }), null);
    });

    it('merges nested objects that the user and a plugin changed', () => {
        run({ platforms: [hue] }, { platforms: [{ ...hue, users: { bridge1: 'new' } }] });
        assert.deepStrictEqual(
            mergePluginChanges(dir, { platforms: [{ ...hue, users: { bridge1: 'a', bridge2: 'user' } }] }),
            { platforms: [{ ...hue, users: { bridge1: 'new', bridge2: 'user' } }] },
        );
    });

    it('finds the entries if a plugin changed their order', () => {
        const second = { ...ring, name: 'Second' };
        run({ platforms: [ring, hue, second] }, { platforms: [hue, { ...second, refreshToken: 'new' }, ring] });
        assert.deepStrictEqual(mergePluginChanges(dir, { platforms: [ring, hue, second] }), {
            platforms: [ring, hue, { ...second, refreshToken: 'new' }],
        });
    });

    it('does not mix entries if a plugin replaced one by another', () => {
        run({ platforms: [ring, hue] }, { platforms: [hue, { platform: 'TV', name: 'TV', key: 'new' }] });
        assert.strictEqual(mergePluginChanges(dir, { platforms: [ring, hue] }), null);
    });

    it('ignores entries that differ only in their child bridge', () => {
        const [first, second] = [1, 2].map(port => ({ ...ring, _bridge: { port } }));
        run({ platforms: [first, second] }, { platforms: [first, { ...second, refreshToken: 'new' }] });
        assert.strictEqual(mergePluginChanges(dir, { platforms: [first, second] }), null);
    });

    it('ignores an entry that the user replaced by two others of the same plugin', () => {
        const [first, second] = ['Door', 'Garden'].map(name => ({ ...ring, name }));
        run({ platforms: [ring] }, { platforms: [{ ...ring, refreshToken: 'new' }] });
        assert.strictEqual(mergePluginChanges(dir, { platforms: [first, second] }), null);
    });

    it('takes over a changed array only if the user did not change it', () => {
        const withDevices = (...devices) => ({ platforms: [{ ...ring, devices }] });
        run(withDevices({ id: 1 }, { id: 2 }), withDevices({ id: 1, token: 'new' }));
        assert.deepStrictEqual(
            mergePluginChanges(dir, withDevices({ id: 1 }, { id: 2 })),
            withDevices({ id: 1, token: 'new' }),
        );
        assert.strictEqual(mergePluginChanges(dir, withDevices({ id: 2 })), null);
    });

    it('takes over values if a plugin also added an entry', () => {
        run({ accessories: [ring] }, { accessories: [hue, { ...ring, refreshToken: 'new' }] });
        assert.deepStrictEqual(mergePluginChanges(dir, { accessories: [ring] }), {
            accessories: [{ ...ring, refreshToken: 'new' }],
        });
    });

    it('returns null after the written configuration was forgotten', () => {
        run({ platforms: [ring] }, { platforms: [{ ...ring, refreshToken: 'new' }] });
        forgetWrittenConfig(dir);
        assert.strictEqual(mergePluginChanges(dir, { platforms: [ring] }), null);
        forgetWrittenConfig(dir);
    });

    it('finds an entry that the user moved', () => {
        run({ platforms: [hue, ring] }, { platforms: [hue, { ...ring, refreshToken: 'new' }] });
        assert.deepStrictEqual(mergePluginChanges(dir, { platforms: [ring] }), {
            platforms: [{ ...ring, refreshToken: 'new' }],
        });
    });

    it('does not write values into the entry of another plugin', () => {
        run({ platforms: [ring] }, { platforms: [{ ...ring, session: 'new' }] });
        assert.strictEqual(mergePluginChanges(dir, { platforms: [hue] }), null);
    });

    it('distinguishes several entries of the same plugin by their name', () => {
        const second = { ...ring, name: 'Second' };
        run({ platforms: [ring, second] }, { platforms: [ring, { ...second, refreshToken: 'new' }] });
        assert.deepStrictEqual(mergePluginChanges(dir, { platforms: [second, ring] }), {
            platforms: [{ ...second, refreshToken: 'new' }, ring],
        });
    });

    it('finds an entry by its name if an entry of another plugin has the same name', () => {
        const entries = [ring, { ...ring, name: 'Second' }, { ...hue, name: 'Ring' }];
        run({ platforms: entries }, { platforms: [{ ...ring, refreshToken: 'new' }, entries[1], entries[2]] });
        assert.deepStrictEqual(mergePluginChanges(dir, { platforms: entries }), {
            platforms: [{ ...ring, refreshToken: 'new' }, entries[1], entries[2]],
        });
    });

    it('finds an entry by its name if the user changed other values in it', () => {
        const second = { ...ring, name: 'Second' };
        run({ platforms: [ring, second] }, { platforms: [ring, { ...second, refreshToken: 'new' }] });
        assert.deepStrictEqual(mergePluginChanges(dir, { platforms: [{ ...second, debug: true }, ring] }), {
            platforms: [{ ...second, debug: true, refreshToken: 'new' }, ring],
        });
    });

    it('finds nothing to change again after the changes were saved', () => {
        run({ platforms: [ring] }, { platforms: [{ ...ring, refreshToken: 'new' }] });
        const merged = mergePluginChanges(dir, { platforms: [ring] });
        assert.strictEqual(mergePluginChanges(dir, merged), null);
    });

    it('does not change the prototype of all objects', () => {
        run(
            { platforms: [ring] },
            JSON.stringify({ platforms: [ring] }).replace('{"platform"', '{"__proto__":{"x":1},"platform"'),
        );
        try {
            assert.strictEqual(mergePluginChanges(dir, { platforms: [ring] }), null);
            assert.strictEqual({}.x, undefined);
        } finally {
            delete Object.prototype.x;
        }
    });

    it('throws if a plugin left an invalid file', () => {
        run({ platforms: [ring] }, '{"platforms": [');
        assert.throws(() => mergePluginChanges(dir, { platforms: [ring] }), SyntaxError);
        assert.strictEqual(readFileSync(path.join(dir, 'config.json'), 'utf8'), '{"platforms": [');
    });
});
