import { splitModule } from './npm';
import type { PluginConfig, PluginConfigSchema, PluginKind, PluginType, TabCacheData, WrapperConfig } from './types';

/**
 * Maps npm modules to their section in the wrapper config (platform/accessory + alias). The version of a module is
 * ignored, so an entry stays valid after an update.
 */
export class TabCache {
    /** The entries by module name without version, to be saved by the caller */
    public readonly data: TabCacheData = {};

    public constructor(cache: TabCacheData) {
        for (const [moduleName, entry] of Object.entries(cache)) {
            this.data[TabCache.getKey(moduleName)] = entry;
        }
    }

    /** Module name without version, as used in `data` */
    public static getKey(moduleName: string): string {
        return splitModule(moduleName)[0];
    }

    /** Set the cache values for the given module. */
    public set(moduleName: string, alias: string, type: PluginType): void {
        this.data[TabCache.getKey(moduleName)] = { pluginAlias: alias, pluginType: type };
    }

    /** All sections of the module. Accessory plugins can have several with the same alias. */
    public findConfigs(moduleName: string, wrapperConfig: WrapperConfig): PluginConfig[] {
        const entry = this.data[TabCache.getKey(moduleName)];
        return entry
            ? TabCache.getList(wrapperConfig, entry.pluginType).filter(c => c[entry.pluginType] === entry.pluginAlias)
            : [];
    }

    /**
     * Like findConfigs(), but also finds sections that were not created with this tab by the alias of the plugin schema,
     * with or without the module name as prefix (`homebridge-x.Alias`). Sections of other modules are not considered.
     */
    public resolveConfigs(
        moduleName: string,
        wrapperConfig: WrapperConfig,
        schema: PluginConfigSchema | null,
    ): PluginConfig[] {
        const configs = this.findConfigs(moduleName, wrapperConfig);
        if (schema) {
            const { pluginType: type, pluginAlias } = schema;
            const aliases = [`${TabCache.getKey(moduleName)}.${pluginAlias}`, pluginAlias];
            configs.push(...this.findUnassigned(type, wrapperConfig).filter(c => aliases.includes(c[type] ?? '')));
        }
        return configs;
    }

    /** The alias for a new section: with the module name as prefix if another module already uses the alias */
    public getNewAlias(moduleName: string, { pluginType, pluginAlias }: PluginConfigSchema): string {
        const key = TabCache.getKey(moduleName);
        const isUsed = Object.entries(this.data).some(
            ([module, entry]) => module !== key && entry.pluginType === pluginType && entry.pluginAlias === pluginAlias,
        );
        return isUsed ? `${key}.${pluginAlias}` : pluginAlias;
    }

    /**
     * Saves a section of the module. Type and alias may differ from the old section.
     *
     * @param moduleName module with or without version
     * @param wrapperConfig is changed
     * @param config the new content
     * @param oldSection the content of the section to replace, a new one is added without it
     * @throws {Error} if the section to replace does not exist anymore
     */
    public saveConfig(
        moduleName: string,
        wrapperConfig: WrapperConfig,
        config: PluginConfig,
        oldSection?: PluginConfig,
    ): void {
        const { type, alias } = TabCache.getTypeAndAlias(config);
        const list = TabCache.getList(wrapperConfig, type);
        if (oldSection) {
            const oldList = TabCache.getList(wrapperConfig, TabCache.getTypeAndAlias(oldSection).type);
            const content = JSON.stringify(oldSection);
            const index = oldList.findIndex(c => JSON.stringify(c) === content);
            if (index === -1) {
                throw new Error('The configuration was changed meanwhile');
            }
            if (oldList === list) {
                list[index] = config;
            } else {
                oldList.splice(index, 1);
                list.push(config);
            }
        } else {
            list.push(config);
        }
        this.set(moduleName, alias, type);
    }

    /**
     * Removes the entry and all sections of the module (see resolveConfigs()), except if another module uses the same
     * alias.
     */
    public removeConfigs(moduleName: string, wrapperConfig: WrapperConfig, schema: PluginConfigSchema | null): void {
        const sections = this.resolveConfigs(moduleName, wrapperConfig, schema);
        delete this.data[TabCache.getKey(moduleName)];
        for (const type of ['platform', 'accessory'] as const) {
            const unassigned = this.findUnassigned(type, wrapperConfig);
            wrapperConfig[TabCache.getKind(type)] = TabCache.getList(wrapperConfig, type).filter(
                c => !sections.includes(c) || !unassigned.includes(c),
            );
        }
    }

    /** All config sections of the given type that no known module claims */
    public findUnassigned(type: PluginType, wrapperConfig: WrapperConfig): PluginConfig[] {
        return TabCache.getList(wrapperConfig, type).filter(
            c => c[type] && !Object.values(this.data).some(e => e.pluginType === type && e.pluginAlias === c[type]),
        );
    }

    /** Gets the plugin type and alias from a config. */
    public static getTypeAndAlias(config: PluginConfig): { type: PluginType; alias: string } {
        if (config.platform) {
            return { type: 'platform', alias: config.platform };
        }
        if (config.accessory) {
            return { type: 'accessory', alias: config.accessory };
        }
        throw new Error(`Unsupported plugin type in: '${JSON.stringify(config)}'`);
    }

    /** Gets the kind (plural) of a given type. */
    public static getKind(type: PluginType): PluginKind {
        switch (type) {
            case 'platform':
                return 'platforms';
            case 'accessory':
                return 'accessories';
            default:
                throw new Error(`Unsupported type ${String(type)}`);
        }
    }

    /** The list of the given type in the wrapper config. It is created if it is missing. */
    public static getList(wrapperConfig: WrapperConfig, type: PluginType): PluginConfig[] {
        const kind = TabCache.getKind(type);
        return (wrapperConfig[kind] ||= new Array<PluginConfig>());
    }
}
