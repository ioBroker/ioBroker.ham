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
        expect(cache.findConfig('webhooks@1.1.0', config)).toBe(config.platforms?.[0]);
    });

    it('finds nothing for unknown modules and missing config sections', () => {
        const cache = new TabCache({ gone: { pluginAlias: 'Gone', pluginType: 'platform' } });
        expect(cache.findConfig('unknown', createConfig())).toBeUndefined();
        expect(cache.findConfig('gone', createConfig())).toBeUndefined();
    });

    describe('resolveConfig', () => {
        const schema = (pluginAlias: string): PluginConfigSchema => ({
            pluginAlias,
            pluginType: 'platform',
            schema: {},
        });

        it('prefers the remembered section to the alias of the schema', () => {
            const config: WrapperConfig = { platforms: [{ platform: 'HttpWebHooks' }, { platform: 'Renamed' }] };
            const cache = new TabCache({ webhooks: { pluginAlias: 'Renamed', pluginType: 'platform' } });
            expect(cache.resolveConfig('webhooks', config, schema('HttpWebHooks'))).toBe(config.platforms?.[1]);
        });

        it('finds a section by the alias of the schema and remembers its name', () => {
            for (const platform of ['Foo', 'homebridge-foo.Foo']) {
                const config: WrapperConfig = { platforms: [{ platform: 'Other' }, { platform }] };
                const cache = new TabCache({});
                expect(cache.resolveConfig('homebridge-foo@1.0.0', config, schema('Foo'))).toBe(config.platforms?.[1]);
                expect(cache.data['homebridge-foo'].pluginAlias).toBe(platform);
            }
        });

        it('prefers the section with the module name and ignores sections of other modules', () => {
            const config: WrapperConfig = { platforms: [{ platform: 'Foo' }, { platform: 'fork-b.Foo' }] };
            const cache = new TabCache({ 'fork-c': { pluginAlias: 'Foo', pluginType: 'platform' } });
            expect(cache.resolveConfig('fork-a', config, schema('Foo'))).toBeUndefined();
            expect(new TabCache({}).resolveConfig('fork-b', config, schema('Foo'))).toBe(config.platforms?.[1]);
        });

        it('finds nothing without schema or matching section and remembers nothing', () => {
            const cache = new TabCache({});
            expect(cache.resolveConfig('a', createConfig(), null)).toBeUndefined();
            expect(cache.resolveConfig('a', createConfig(), schema('A'))).toBeUndefined();
            expect(cache.data).toEqual({});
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
        cache.addConfig('webhooks', config, { platform: 'HttpWebHooks', second: true });
        expect(config.platforms).toHaveLength(3);
    });

    it('replaces a section and remembers a changed alias', () => {
        const config = createConfig();
        const cache = new TabCache(webhooks);
        cache.updateConfig('webhooks', config, { platform: 'Renamed' });
        expect(config.platforms).toEqual([{ platform: 'Renamed' }, { platform: 'Other' }]);
        expect(cache.findConfig('webhooks', config)).toEqual({ platform: 'Renamed' });
    });

    it('moves a section if its type changes', () => {
        const config = createConfig();
        new TabCache(webhooks).updateConfig('webhooks', config, { accessory: 'New' });
        expect(config.platforms).toEqual([{ platform: 'Other' }]);
        expect(config.accessories?.[1]).toEqual({ accessory: 'New' });
    });

    it('adds the section on update if there is none', () => {
        const config = createConfig();
        new TabCache({}).updateConfig('a', config, { platform: 'A' });
        expect(config.platforms?.[2]).toEqual({ platform: 'A' });
    });

    it('does not touch other sections if the entry has no section anymore', () => {
        const gone: TabCacheData = { gone: { pluginAlias: 'Gone', pluginType: 'platform' } };
        const config = createConfig();
        expect(new TabCache(gone).removeConfig('gone', config)).toBe(false);
        expect(config).toEqual(createConfig());
        new TabCache(gone).updateConfig('gone', config, { platform: 'Gone' });
        expect(config.platforms).toEqual([...(createConfig().platforms || []), { platform: 'Gone' }]);
    });

    it('removes section and entry', () => {
        const config = createConfig();
        const cache = new TabCache(webhooks);
        expect(cache.removeConfig('webhooks@2.0.0', config)).toBe(true);
        expect(config.platforms).toEqual([{ platform: 'Other' }]);
        expect(cache.data).toEqual({});
        expect(cache.removeConfig('webhooks', config)).toBe(false);
        expect(config.platforms).toHaveLength(1);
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
