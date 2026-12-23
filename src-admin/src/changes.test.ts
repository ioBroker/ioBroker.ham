import { describe, expect, it } from 'vitest';
import { removePlugin, savePlugin, updateLibrary } from './changes';
import type { HamNative, PluginConfigSchema } from './types';

function createConfig(): HamNative {
    return {
        libraries: 'homebridge-a@1.0.0, homebridge-b',
        wrapperConfig: { platforms: [{ platform: 'A', key: 1 }, { platform: 'Own' }], accessories: [] },
        wrapperConfigInvalid: false,
        useGlobalHomebridge: false,
        tabCache: { 'homebridge-a': { pluginAlias: 'A', pluginType: 'platform' } },
    };
}

describe('updateLibrary', () => {
    it('changes only the version of the module', () => {
        expect(updateLibrary('homebridge-a@1.1.0')(createConfig())).toEqual({
            libraries: 'homebridge-a@1.1.0 homebridge-b',
        });
    });

    it('fails if the module was removed meanwhile', () => {
        expect(() => updateLibrary('homebridge-c@1.0.0')(createConfig())).toThrow('not installed');
    });
});

describe('savePlugin', () => {
    it('adds a new module with its section', () => {
        const change = savePlugin('homebridge-c@1.0.0', { platform: 'C' })(createConfig());
        expect(change.libraries).toBe('homebridge-a@1.0.0 homebridge-b homebridge-c@1.0.0');
        expect(change.wrapperConfig?.platforms).toHaveLength(3);
        expect(change.tabCache?.['homebridge-c']).toEqual({ pluginAlias: 'C', pluginType: 'platform' });
    });

    it('replaces the section by content and keeps the libraries', () => {
        const change = savePlugin(
            'homebridge-a@1.0.0',
            { platform: 'A', key: 2 },
            { platform: 'A', key: 1 },
        )(createConfig());
        expect(change.wrapperConfig?.platforms).toEqual([{ platform: 'A', key: 2 }, { platform: 'Own' }]);
        expect(change).not.toHaveProperty('libraries');
    });

    it('fails if the section was changed meanwhile', () => {
        const save = savePlugin('homebridge-a', { platform: 'A', key: 3 }, { platform: 'A', key: 2 });
        expect(() => save(createConfig())).toThrow('changed meanwhile');
    });
});

describe('removePlugin', () => {
    it('removes module, section and cache entry', () => {
        expect(removePlugin('homebridge-a', null)(createConfig())).toEqual({
            libraries: 'homebridge-b',
            wrapperConfig: { platforms: [{ platform: 'Own' }], accessories: [] },
            tabCache: {},
        });
    });

    it('finds a section that was not created with the tab by the schema', () => {
        const schema: PluginConfigSchema = { pluginAlias: 'Own', pluginType: 'platform', schema: {} };
        const change = removePlugin('homebridge-b', schema)(createConfig());
        expect(change.wrapperConfig?.platforms).toEqual([{ platform: 'A', key: 1 }]);
    });
});
