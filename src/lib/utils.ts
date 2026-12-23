import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';

import type { AdapterTimers, CharacteristicValue, HapCharacteristic, SetValueCallback, WrapperConfig } from './types';

/** JSON.stringify that drops repeated objects, because HAP objects reference their parents */
export function customStringify(v: unknown, _func?: unknown, intent?: number): string {
    const cache = new Map<object, boolean>();
    return JSON.stringify(
        v,
        (_key: string, value: unknown): unknown => {
            if (typeof value === 'object' && value !== null) {
                if (cache.get(value)) {
                    // Circular reference was found, discard key
                    return;
                }
                // Store value in our map
                cache.set(value, true);
            }
            return value;
        },
        intent,
    );
}

/** Text of anything that can be thrown, e.g. an Error, a HAP status number or an object with circular references */
export function errorToString(err: unknown): string {
    if (err instanceof Error) {
        return String(err);
    }
    return typeof err === 'string' ? err : inspect(err);
}

/** Maximum time in ms to wait for a plugin, some never answer. HAP-NodeJS has a similar limit for HomeKit requests. */
const MAX_WRITE_TIME = 10_000;

/**
 * Sets a value and resolves when the plugin has processed it: false if it was rejected, otherwise true, also if there was
 * no answer in time. Until then the characteristic still has the old value.
 */
export function writeCharacteristic(
    characteristic: HapCharacteristic,
    value: CharacteristicValue,
    timers: AdapterTimers,
    callback?: SetValueCallback,
): Promise<boolean> {
    return new Promise(resolve => {
        const timeout = timers.setTimeout(() => resolve(true), MAX_WRITE_TIME);
        characteristic.setValue(value, (err, newValue) => {
            timers.clearTimeout(timeout);
            resolve(!err);
            callback?.(err, newValue);
        });
    });
}

export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `native.wrapperConfig` is a JSON string (JsonConfig editor) or an object (instances created before). A missing
 * configuration is treated as empty.
 *
 * @throws {SyntaxError | TypeError} if the string is no valid JSON or the value is no object
 */
export function parseWrapperConfig(wrapperConfig: WrapperConfig | string | null | undefined): WrapperConfig {
    if (!wrapperConfig) {
        return {};
    }
    const config: unknown = typeof wrapperConfig === 'string' ? JSON.parse(wrapperConfig) : wrapperConfig;
    if (!isObject(config)) {
        throw new TypeError('The configuration must be a JSON object');
    }
    return config;
}

/** Splits `native.libraries` (separated by spaces, commas or semicolons) into the single npm modules */
export function splitLibraries(libraries: string): string[] {
    // empty entries (leading or trailing separators) would run "npm install" without a package
    return libraries
        .split(/[,;\s]+/)
        .map(e => e.trim())
        .filter(e => !!e);
}

/** Directory name of an npm module reference like `name@1.2.3` or `@scope/name@1.2.3` */
export function getLibraryDir(npmLib: string): string {
    // split on @, but not at the very beginning (scoped packages)
    return npmLib.split(/(?<!^)@/)[0];
}

/** The exact version of an npm module reference like `name@1.2.3`, undefined for ranges, tags and names without version */
export function getPinnedVersion(npmLib: string): string | undefined {
    const version = npmLib.substring(getLibraryDir(npmLib).length + 1);
    return /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version) ? version : undefined;
}

/**
 * Checks if an npm module has to be (re)installed.
 *
 * @param packageJson content of the package.json of the installed module or null if it does not exist
 * @param wantedVersion exact version or undefined if every version is fine
 */
export function isInstallNeeded(packageJson: string | null, wantedVersion: string | undefined): boolean {
    if (packageJson === null) {
        return true;
    }
    try {
        const content: unknown = JSON.parse(packageJson);
        return !isObject(content) || (wantedVersion !== undefined && content.version !== wantedVersion);
    } catch {
        return true;
    }
}

/** Values that most likely mean "no value available yet" and are not written before the state object exists */
export function isEmptyValue(value: CharacteristicValue | undefined): boolean {
    return value === null || value === 0 || value === false || value === undefined || value === '';
}

/** Fills the defaults of a state common, that the mapper did not set */
export function completeStateCommon(
    common: Partial<ioBroker.StateCommon> | undefined,
    name: string,
): Partial<ioBroker.StateCommon> {
    common ||= {};
    if (common.name === undefined) {
        common.name = name;
    }
    if (common.role === undefined) {
        common.role = 'state';
    }
    if (common.read === undefined && common.write === undefined) {
        common.read = true;
    }
    if (common.type === undefined) {
        common.type = 'string';
    }
    if (common.unit === undefined) {
        common.unit = '';
    }
    return common;
}

/** Content of the file or null if it does not exist or cannot be read */
export function readTextFile(file: string): string | null {
    try {
        return readFileSync(file, 'utf8');
    } catch {
        return null;
    }
}

/** The `dependencies` of a package.json, empty if the file cannot be read */
export function readDependencies(packageFile: string): Record<string, unknown> {
    try {
        const content: unknown = JSON.parse(readTextFile(packageFile) ?? '{}');
        return isObject(content) && isObject(content.dependencies) ? content.dependencies : {};
    } catch {
        return {};
    }
}
