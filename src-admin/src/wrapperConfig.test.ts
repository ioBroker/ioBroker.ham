import { describe, expect, it } from 'vitest';
import { parseNative, serializeChanges } from './wrapperConfig';

describe('parseNative', () => {
    it('keeps the wrapperConfig object', () => {
        const native = { libraries: '', wrapperConfig: { platforms: [], accessories: [] } };
        const parsed = parseNative(native);
        expect(parsed.wrapperConfig).toBe(native.wrapperConfig);
        expect(parsed.wrapperConfigInvalid).toBe(false);
    });

    it('parses the JSON string of the JsonConfig editor without changing the original', () => {
        const native = { libraries: 'a', wrapperConfig: '{ "platforms": [{ "platform": "P" }], "accessories": [] }' };
        const parsed = parseNative(native);
        expect(parsed.libraries).toBe('a');
        expect(parsed.wrapperConfig).toEqual({ platforms: [{ platform: 'P' }], accessories: [] });
        expect(typeof native.wrapperConfig).toBe('string');
    });

    it('uses an empty config if nothing is stored', () => {
        for (const native of [{}, { wrapperConfig: '' }]) {
            const parsed = parseNative(native);
            expect(parsed.wrapperConfig).toEqual({});
            expect(parsed.wrapperConfigInvalid).toBe(false);
        }
    });

    it('marks invalid JSON and values that are no object', () => {
        for (const wrapperConfig of ['{ broken', 'null', '[]', [], '{ "platforms": { "platform": "P" } }']) {
            const parsed = parseNative({ wrapperConfig });
            expect(parsed.wrapperConfigInvalid).toBe(true);
            expect(parsed.wrapperConfig).toEqual({});
        }
    });

    it('takes over the cache that former versions stored as _tabCache', () => {
        const oldCache = { a: { pluginAlias: 'A', pluginType: 'platform' } };
        const newCache = { b: { pluginAlias: 'B', pluginType: 'platform' } };
        const libraries = 'a@1.0.0 b';
        expect(parseNative({ libraries, _tabCache: oldCache }).tabCache).toEqual(oldCache);
        expect(parseNative({ libraries, _tabCache: oldCache, tabCache: newCache }).tabCache).toEqual(newCache);
        expect(parseNative({}).tabCache).toEqual({});
    });

    it('drops cache entries of modules that are not installed', () => {
        const tabCache = {
            '@s/a@1.0.0': { pluginAlias: 'A', pluginType: 'platform' },
            b: { pluginAlias: 'B', pluginType: 'platform' },
        };
        expect(Object.keys(parseNative({ libraries: '@s/a@2.0.0', tabCache }).tabCache)).toEqual(['@s/a@1.0.0']);
    });
});

describe('serializeChanges', () => {
    const config = { platforms: [{ platform: 'P' }], accessories: [] };

    it('writes the config as indented string if it was stored as string', () => {
        const changes = serializeChanges({ wrapperConfig: '{}' }, { wrapperConfig: config, libraries: 'a' });
        expect(changes).toEqual({ wrapperConfig: JSON.stringify(config, null, 2), libraries: 'a' });
    });

    it('keeps objects if it was stored as object', () => {
        const changes = serializeChanges({ wrapperConfig: {} }, { wrapperConfig: config });
        expect(changes.wrapperConfig).toBe(config);
    });

    it('leaves other changes alone', () => {
        expect(serializeChanges({ wrapperConfig: '{}' }, { libraries: 'b' })).toEqual({ libraries: 'b' });
    });
});
