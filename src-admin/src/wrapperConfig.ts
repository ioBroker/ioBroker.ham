import { TabCache } from './TabCache';
import { splitLibraries } from './npm';
import { isObject } from './pluginConfig';
import type { HamNative, TabCacheData, WrapperConfig } from './types';

function isWrapperConfig(value: unknown): value is WrapperConfig {
    return isObject(value) && [value.platforms, value.accessories].every(list => !list || Array.isArray(list));
}

function parseWrapperConfig(stored: unknown): WrapperConfig | null {
    try {
        const config: unknown = typeof stored === 'string' ? JSON.parse(stored || '{}') : (stored ?? {});
        return isWrapperConfig(config) ? config : null;
    } catch {
        return null;
    }
}

/** Entries of modules that were removed would hide config sections from the selection */
function keepInstalled(cache: TabCacheData, libraries: string | undefined): TabCacheData {
    const installed = splitLibraries(libraries).map(TabCache.getKey);
    return Object.fromEntries(Object.entries(cache).filter(([module]) => installed.includes(TabCache.getKey(module))));
}

/**
 * Returns the native config with `wrapperConfig` as object. The JsonConfig editor stores it as JSON string, instances
 * created before have an object. If it is invalid, `wrapperConfigInvalid` is set and nothing may be saved,
 * because that would overwrite the text of the user.
 */
export function parseNative(native: Record<string, any>): HamNative {
    const wrapperConfig = parseWrapperConfig(native.wrapperConfig);
    return {
        ...native,
        libraries: native.libraries || '',
        useGlobalHomebridge: !!native.useGlobalHomebridge,
        wrapperConfig: wrapperConfig || {},
        wrapperConfigInvalid: !wrapperConfig,
        tabCache: keepInstalled(native.tabCache || native._tabCache || {}, native.libraries),
    };
}

/**
 * Prepares the changes of the tab for saving: if the stored `wrapperConfig` is a string (JsonConfig editor),
 * the changed one is written as indented JSON string again.
 */
export function serializeChanges(native: Record<string, any>, changes: Partial<HamNative>): Record<string, unknown> {
    const newChanges: Record<string, unknown> = { ...changes };
    if (changes.wrapperConfig && typeof native.wrapperConfig === 'string') {
        newChanges.wrapperConfig = JSON.stringify(changes.wrapperConfig, null, 2);
    }
    return newChanges;
}
