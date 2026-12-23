import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { WrapperConfig } from './types';
import { isObject, parseWrapperConfig } from './utils';

type ConfigEntry = Record<string, unknown>;

const CONFIG_FILE = 'config.json';
/** Copy of config.json as it was before the start of Homebridge */
const WRITTEN_CONFIG_FILE = 'config.written.json';

function getEntries(config: WrapperConfig, section: 'platforms' | 'accessories'): ConfigEntry[] {
    const entries: unknown = config[section];
    return Array.isArray(entries) ? entries.filter(isObject) : [];
}

type EntryComparison = (a: ConfigEntry, b: ConfigEntry) => boolean;

const isSamePlugin: EntryComparison = (a, b) => a.platform === b.platform && a.accessory === b.accessory;
const isSameName: EntryComparison = (a, b) => isSamePlugin(a, b) && a.name === b.name;

/**
 * Returns the counterpart of an entry of `ownList` in `list`, or null if it is not clear which one it is: a comparison
 * must match exactly one entry in both lists. The only entry of a plugin may have another name.
 */
function findCounterpart(entry: ConfigEntry, ownList: ConfigEntry[], list: ConfigEntry[]): ConfigEntry | null {
    for (const isSame of [isSamePlugin, isSameName]) {
        const found = list.filter(other => isSame(entry, other));
        if (found.length === 1 && ownList.filter(other => isSame(entry, other)).length === 1) {
            return found[0];
        }
    }
    return null;
}

/** Every object has these properties, writing into them would change the prototype of all objects */
const PROTOTYPE_KEYS = ['__proto__', 'constructor'];

function applyChanges(target: ConfigEntry, written: ConfigEntry, current: ConfigEntry): void {
    for (const [key, currentValue] of Object.entries(current)) {
        const writtenValue = written[key];
        const targetValue = target[key];
        if (PROTOTYPE_KEYS.includes(key) || isDeepStrictEqual(currentValue, writtenValue)) {
            continue;
        }
        if (isObject(currentValue) && isObject(writtenValue) && isObject(targetValue)) {
            applyChanges(targetValue, writtenValue, currentValue);
        } else if (isDeepStrictEqual(targetValue, writtenValue)) {
            target[key] = currentValue;
        }
    }
}

/** Must be called after config.json was written and before Homebridge starts, see {@link mergePluginChanges} */
export function rememberWrittenConfig(configDir: string): void {
    copyFileSync(join(configDir, CONFIG_FILE), join(configDir, WRITTEN_CONFIG_FILE));
}

/** Must be called before config.json is written, otherwise a failed start leaves two files that do not belong together */
export function forgetWrittenConfig(configDir: string): void {
    rmSync(join(configDir, WRITTEN_CONFIG_FILE), { force: true });
}

/**
 * Some plugins save values in the config.json of Homebridge, e.g. a renewed login token. Without them the next login
 * fails, but the adapter writes the file again at every start.
 *
 * Only changed and added values in the `platforms` and `accessories` entries are used. Values that the user changed in
 * the meantime win. An array is one value. Several entries of the same plugin need different names, otherwise their changes
 * are ignored: values, e.g. a token, must not get into the wrong entry.
 *
 * @returns the configuration with the changes of the plugins, or null if there are none
 * @throws {Error} if one of the files cannot be read or is no valid JSON
 */
export function mergePluginChanges(configDir: string, wrapperConfig: WrapperConfig): WrapperConfig | null {
    const files = [WRITTEN_CONFIG_FILE, CONFIG_FILE].map(name => join(configDir, name));
    if (!files.every(file => existsSync(file))) {
        return null;
    }
    const [written, current] = files.map(file => parseWrapperConfig(readFileSync(file, 'utf8')));
    const merged = structuredClone(wrapperConfig);
    for (const section of ['platforms', 'accessories'] as const) {
        const writtenEntries = getEntries(written, section);
        const currentEntries = getEntries(current, section);
        const targetEntries = getEntries(merged, section);
        for (const entry of currentEntries) {
            const writtenEntry = findCounterpart(entry, currentEntries, writtenEntries);
            const target = writtenEntry && findCounterpart(writtenEntry, writtenEntries, targetEntries);
            if (target) {
                applyChanges(target, writtenEntry, entry);
            }
        }
    }
    return isDeepStrictEqual(merged, wrapperConfig) ? null : merged;
}
