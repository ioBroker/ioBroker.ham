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

    private locateConfig(
        moduleName: string,
        wrapperConfig: WrapperConfig,
    ): { configList: PluginConfig[]; configIndex: number } | undefined {
        const entry = this.data[TabCache.getKey(moduleName)];
        if (!entry) {
            return undefined;
        }
        const configList = TabCache.getList(wrapperConfig, entry.pluginType);
        const configIndex = configList.findIndex(c => c[entry.pluginType] === entry.pluginAlias);
        return configIndex < 0 ? undefined : { configList, configIndex };
    }

    /** The section of the module, undefined if the module is unknown or the section does not exist (anymore) */
    public findConfig(moduleName: string, wrapperConfig: WrapperConfig): PluginConfig | undefined {
        const location = this.locateConfig(moduleName, wrapperConfig);
        return location?.configList[location.configIndex];
    }

    /**
     * Like findConfig(), but also finds a section that was not created with this tab by the alias of the plugin schema,
     * with or without the module name as prefix (`homebridge-x.Alias`), and remembers it. Sections of other modules are
     * not considered.
     */
    public resolveConfig(
        moduleName: string,
        wrapperConfig: WrapperConfig,
        schema: PluginConfigSchema | null,
    ): PluginConfig | undefined {
        const knownConfig = this.findConfig(moduleName, wrapperConfig);
        if (knownConfig || !schema) {
            return knownConfig;
        }
        const { pluginType: type, pluginAlias } = schema;
        const unassigned = this.findUnassigned(type, wrapperConfig);
        for (const alias of [`${TabCache.getKey(moduleName)}.${pluginAlias}`, pluginAlias]) {
            const config = unassigned.find(c => c[type] === alias);
            if (config) {
                this.set(moduleName, alias, type);
                return config;
            }
        }
        return undefined;
    }

    /** The alias for a new section: with the module name as prefix if another module already uses the alias */
    public getNewAlias(moduleName: string, { pluginType, pluginAlias }: PluginConfigSchema): string {
        const key = TabCache.getKey(moduleName);
        const isUsed = Object.entries(this.data).some(
            ([module, entry]) => module !== key && entry.pluginType === pluginType && entry.pluginAlias === pluginAlias,
        );
        return isUsed ? `${key}.${pluginAlias}` : pluginAlias;
    }

    /** Adds a section for the module, also if there is already one with the same alias */
    public addConfig(moduleName: string, wrapperConfig: WrapperConfig, config: PluginConfig): void {
        const { type, alias } = TabCache.getTypeAndAlias(config);
        TabCache.getList(wrapperConfig, type).push(config);
        this.set(moduleName, alias, type);
    }

    /** Replaces the section of the module or adds it if there is none. Type and alias may differ from the old section. */
    public updateConfig(moduleName: string, wrapperConfig: WrapperConfig, config: PluginConfig): void {
        const { type, alias } = TabCache.getTypeAndAlias(config);
        const location = this.locateConfig(moduleName, wrapperConfig);
        if (location && location.configList === TabCache.getList(wrapperConfig, type)) {
            location.configList[location.configIndex] = config;
            this.set(moduleName, alias, type);
            return;
        }
        location?.configList.splice(location.configIndex, 1);
        this.addConfig(moduleName, wrapperConfig, config);
    }

    /**
     * Removes the section and the entry of the module.
     *
     * @returns false if the module has no section
     */
    public removeConfig(moduleName: string, wrapperConfig: WrapperConfig): boolean {
        const location = this.locateConfig(moduleName, wrapperConfig);
        location?.configList.splice(location.configIndex, 1);
        delete this.data[TabCache.getKey(moduleName)];
        return !!location;
    }

    /** All config sections of the given type that no known module claims */
    public findUnassigned(type: PluginType, wrapperConfig: WrapperConfig): PluginConfig[] {
        return TabCache.getList(wrapperConfig, type).filter(
            c => !Object.values(this.data).some(e => e.pluginType === type && e.pluginAlias === c[type]),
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
