import { TabCache } from './TabCache';
import { findInstalled, splitLibraries, splitModule } from './npm';
import type { HamNative, PluginConfig, PluginConfigSchema } from './types';

/**
 * Calculates the changed attributes from the current instance config. It may change the given config.
 *
 * @throws {Error} if the change does not fit to the current config anymore
 */
export type NativeChange = (config: HamNative) => Partial<HamNative>;

/** Writes the new version of an installed module into the libraries */
export function updateLibrary(packageRef: string): NativeChange {
    return ({ libraries }) => {
        const installed = splitLibraries(libraries);
        const index = findInstalled(installed, splitModule(packageRef)[0]);
        if (index === -1) {
            throw new Error(`${packageRef} is not installed anymore`);
        }
        installed[index] = packageRef;
        return { libraries: installed.join(' ') };
    };
}

/**
 * Saves the config section of a module and adds the module to the libraries if it is new.
 *
 * @param moduleName module with or without version
 * @param section the new content
 * @param oldSection the content of the section to replace, a new one is added without it
 */
export function savePlugin(moduleName: string, section: PluginConfig, oldSection?: PluginConfig): NativeChange {
    return ({ libraries, wrapperConfig, tabCache }) => {
        const cache = new TabCache(tabCache);
        cache.saveConfig(moduleName, wrapperConfig, section, oldSection);
        const change: Partial<HamNative> = { wrapperConfig, tabCache: cache.data };
        const installed = splitLibraries(libraries);
        if (findInstalled(installed, splitModule(moduleName)[0]) === -1) {
            change.libraries = [...installed, moduleName].join(' ');
        }
        return change;
    };
}

/** Removes a module with its config sections. The schema finds sections that were not created with this tab. */
export function removePlugin(moduleName: string, schema: PluginConfigSchema | null): NativeChange {
    return ({ libraries, wrapperConfig, tabCache }) => {
        const installed = splitLibraries(libraries);
        const index = findInstalled(installed, moduleName);
        if (index !== -1) {
            installed.splice(index, 1);
        }
        const cache = new TabCache(tabCache);
        cache.removeConfigs(moduleName, wrapperConfig, schema);
        return { libraries: installed.join(' '), wrapperConfig, tabCache: cache.data };
    };
}
