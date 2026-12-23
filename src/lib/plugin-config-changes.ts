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

/** The wrapper does not write the child bridge settings */
function withoutBridge({ _bridge, ...entry }: ConfigEntry): ConfigEntry {
    return entry;
}

/**
 * Returns the counterpart of an entry of `ownList` in `list`, or null if it is not clear which one it is. A single entry
 * of a plugin is always the counterpart, because it can have a new name.
 */
function findCounterpart(entry: ConfigEntry, ownList: ConfigEntry[], list: ConfigEntry[]): ConfigEntry | null {
    const isSamePlugin = (other: ConfigEntry): boolean =>
        other.platform === entry.platform && other.accessory === entry.accessory;
    const isSameName = (other: ConfigEntry): boolean => isSamePlugin(other) && other.name === entry.name;
    for (const isSame of [isSamePlugin, isSameName]) {
        const found = list.filter(isSame);
        if (found.length === 1 && ownList.filter(isSame).length === 1) {
            return found[0];
        }
    }
    return null;
}

/** Every object has these properties, writing into them would change the prototype of all objects */
const PROTOTYPE_KEYS = ['__proto__', 'constructor'];

function applyChanges(target: ConfigEntry, written: ConfigEntry, current: ConfigEntry): boolean {
    let changed = false;
    for (const [key, currentValue] of Object.entries(current)) {
        const writtenValue = written[key];
        const targetValue = target[key];
        if (PROTOTYPE_KEYS.includes(key) || isDeepStrictEqual(currentValue, writtenValue)) {
            continue;
        }
        if (isObject(currentValue) && isObject(writtenValue) && isObject(targetValue)) {
            changed = applyChanges(targetValue, writtenValue, currentValue) || changed;
        } else if (isDeepStrictEqual(targetValue, writtenValue)) {
            target[key] = currentValue;
            changed = true;
        }
    }
    return changed;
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
 * the meantime win. An array is one value.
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
    let changed = false;
    for (const section of ['platforms', 'accessories'] as const) {
        const writtenEntries = getEntries(written, section);
        const currentEntries = getEntries(current, section);
        const targetEntries = getEntries(merged, section);
        const unchangedEntries = writtenEntries.map(writtenEntry =>
            targetEntries.find(entry => isDeepStrictEqual(withoutBridge(entry), withoutBridge(writtenEntry))),
        );
        for (const [i, entry] of currentEntries.entries()) {
            const writtenEntry =
                currentEntries.length === writtenEntries.length
                    ? writtenEntries[i]
                    : findCounterpart(entry, currentEntries, writtenEntries);
            const target =
                writtenEntry &&
                (unchangedEntries[writtenEntries.indexOf(writtenEntry)] ??
                    findCounterpart(writtenEntry, writtenEntries, targetEntries));
            if (target) {
                changed = applyChanges(target, writtenEntry, entry) || changed;
            }
        }
    }
    return changed ? merged : null;
}
