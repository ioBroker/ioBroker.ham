import { describe, expect, it } from 'vitest';
import { TabCache } from './TabCache';
import type { PluginConfigSchema, TabCacheData, WrapperConfig } from './types';

function createConfig(): WrapperConfig {
    return {
        platforms: [{ platform: 'HttpWebHooks', sensors: [] }, { platform: 'Other' }],
        accessories: [{ accessory: 'SunPosition', name: 'Sun' }],
    };
}

describe('TabCache', () => {
    const webhooks: TabCacheData = { webhooks: { pluginAlias: 'HttpWebHooks', pluginType: 'platform' } };

    it('stores alias and type by module name without version', () => {
        const cache = new TabCache({ '@scope/old@1.0.0': { pluginAlias: 'Old', pluginType: 'platform' } });
        cache.set('homebridge-sun-position@0.2.2', 'SunPosition', 'accessory');
        expect(cache.data).toEqual({
            '@scope/old': { pluginAlias: 'Old', pluginType: 'platform' },
            'homebridge-sun-position': { pluginAlias: 'SunPosition', pluginType: 'accessory' },
        });
    });

    it('does not change the given object', () => {
        const data: TabCacheData = {};
        new TabCache(data).set('a', 'A', 'platform');
        expect(data).toEqual({});
    });

    it('finds the config of a module in any version', () => {
        const config = createConfig();
        const cache = new TabCache({ 'webhooks@1.0.0': webhooks.webhooks });
        expect(cache.findConfigs('webhooks@1.1.0', config)).toEqual([config.platforms?.[0]]);
    });

    it('finds nothing for unknown modules and missing config sections', () => {
        const cache = new TabCache({ gone: { pluginAlias: 'Gone', pluginType: 'platform' } });
        expect(cache.findConfigs('unknown', createConfig())).toEqual([]);
        expect(cache.findConfigs('gone', createConfig())).toEqual([]);
    });

    describe('resolveConfigs', () => {
        const schema = (pluginAlias: string): PluginConfigSchema => ({
            pluginAlias,
            pluginType: 'platform',
            schema: {},
        });

        it('finds the remembered section first and the ones with the alias of the schema', () => {
            const config: WrapperConfig = { platforms: [{ platform: 'HttpWebHooks' }, { platform: 'Renamed' }] };
            const cache = new TabCache({ webhooks: { pluginAlias: 'Renamed', pluginType: 'platform' } });
            expect(cache.resolveConfigs('webhooks', config, schema('HttpWebHooks'))).toEqual([
                { platform: 'Renamed' },
                { platform: 'HttpWebHooks' },
            ]);
        });

        it('finds all sections by the alias of the schema with and without the module name', () => {
            const config: WrapperConfig = {
                platforms: [{ platform: 'Other' }, { platform: 'Foo' }, { platform: 'homebridge-foo.Foo' }],
            };
            expect(new TabCache({}).resolveConfigs('homebridge-foo@1.0.0', config, schema('Foo'))).toEqual([
                { platform: 'Foo' },
                { platform: 'homebridge-foo.Foo' },
            ]);
        });

        it('ignores sections of other modules', () => {
            const config: WrapperConfig = { platforms: [{ platform: 'Foo' }, { platform: 'fork-b.Foo' }] };
            const cache = new TabCache({ 'fork-c': { pluginAlias: 'Foo', pluginType: 'platform' } });
            expect(cache.resolveConfigs('fork-a', config, schema('Foo'))).toEqual([]);
            expect(cache.resolveConfigs('fork-b', config, schema('Foo'))).toEqual([{ platform: 'fork-b.Foo' }]);
        });

        it('finds nothing without schema or matching section', () => {
            const cache = new TabCache({});
            expect(cache.resolveConfigs('a', createConfig(), null)).toEqual([]);
            expect(cache.resolveConfigs('a', createConfig(), schema('A'))).toEqual([]);
        });
    });

    it('gives a new section an own alias if another module uses the one of the schema', () => {
        const schema: PluginConfigSchema = { pluginAlias: 'Foo', pluginType: 'platform', schema: {} };
        const cache = new TabCache({ 'fork-a': { pluginAlias: 'Foo', pluginType: 'platform' } });
        expect(cache.getNewAlias('fork-a@1.0.0', schema)).toBe('Foo');
        expect(cache.getNewAlias('fork-b@1.0.0', schema)).toBe('fork-b.Foo');
        expect(cache.getNewAlias('fork-b', { ...schema, pluginType: 'accessory' })).toBe('Foo');
    });

    it('adds a section', () => {
        const config = createConfig();
        const cache = new TabCache(webhooks);
        cache.saveConfig('webhooks', config, { platform: 'HttpWebHooks', second: true });
        expect(config.platforms).toHaveLength(3);
    });

    it('replaces the given section and remembers a changed alias', () => {
        const config = createConfig();
        const cache = new TabCache(webhooks);
        cache.saveConfig('webhooks', config, { platform: 'Renamed' }, config.platforms?.[0]);
        expect(config.platforms).toEqual([{ platform: 'Renamed' }, { platform: 'Other' }]);
        expect(cache.findConfigs('webhooks', config)).toEqual([{ platform: 'Renamed' }]);
    });

    it('replaces only the given one of several sections with the same alias', () => {
        const config: WrapperConfig = {
            accessories: [
                { accessory: 'A', name: '1' },
                { accessory: 'A', name: '2' },
            ],
        };
        new TabCache({}).saveConfig('a', config, { accessory: 'A', name: 'new' }, config.accessories?.[1]);
        expect(config.accessories?.map(a => a.name)).toEqual(['1', 'new']);
    });

    it('moves a section if its type changes', () => {
        const config = createConfig();
        new TabCache(webhooks).saveConfig('webhooks', config, { accessory: 'New' }, config.platforms?.[0]);
        expect(config.platforms).toEqual([{ platform: 'Other' }]);
        expect(config.accessories?.[1]).toEqual({ accessory: 'New' });
    });

    it('does not touch other sections if the entry has no section anymore', () => {
        const config = createConfig();
        const cache = new TabCache({ gone: { pluginAlias: 'Gone', pluginType: 'platform' } });
        cache.removeConfigs('gone', config, null);
        expect(config).toEqual(createConfig());
    });

    it('removes all sections and the entry', () => {
        const config = createConfig();
        config.platforms?.push({ platform: 'HttpWebHooks', second: true });
        const cache = new TabCache(webhooks);
        cache.removeConfigs('webhooks@2.0.0', config, null);
        expect(config.platforms).toEqual([{ platform: 'Other' }]);
        expect(config.accessories).toEqual(createConfig().accessories);
        expect(cache.data).toEqual({});
    });

    it('removes all sections of an accessory plugin', () => {
        const config = createConfig();
        const cache = new TabCache({ sun: { pluginAlias: 'SunPosition', pluginType: 'accessory' } });
        cache.removeConfigs('sun', config, null);
        expect(config.accessories).toEqual([]);
        expect(config.platforms).toEqual(createConfig().platforms);
    });

    it('keeps the sections on removal if another module uses the same alias', () => {
        const config = createConfig();
        const cache = new TabCache({ ...webhooks, fork: webhooks.webhooks });
        cache.removeConfigs('fork', config, null);
        expect(config).toEqual(createConfig());
        expect(Object.keys(cache.data)).toEqual(['webhooks']);
    });

    it('ignores entries without type in the unassigned sections', () => {
        expect(new TabCache({}).findUnassigned('platform', { platforms: [{ name: 'broken' }] })).toEqual([]);
    });

    it('creates missing lists in the wrapper config', () => {
        const config: WrapperConfig = { platforms: [] };
        expect(TabCache.getList(config, 'accessory')).toEqual([]);
        expect(config.accessories).toEqual([]);
    });

    it('finds the config sections that no module claims', () => {
        const cache = new TabCache({ webhooks: { pluginAlias: 'HttpWebHooks', pluginType: 'platform' } });
        expect(cache.findUnassigned('platform', createConfig())).toEqual([{ platform: 'Other' }]);
        expect(cache.findUnassigned('accessory', createConfig())).toEqual([{ accessory: 'SunPosition', name: 'Sun' }]);
    });

    it('detects the type and alias of a config section', () => {
        expect(TabCache.getTypeAndAlias({ platform: 'X' })).toEqual({ type: 'platform', alias: 'X' });
        expect(TabCache.getTypeAndAlias({ accessory: 'X' })).toEqual({ type: 'accessory', alias: 'X' });
        expect(() => TabCache.getTypeAndAlias({ name: 'X' })).toThrow(/Unsupported plugin type/);
    });

    it('maps the type to the list name', () => {
        expect(TabCache.getKind('platform')).toBe('platforms');
        expect(TabCache.getKind('accessory')).toBe('accessories');
    });
});
