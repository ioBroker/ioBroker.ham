import type { PluginConfig, PluginConfigSchema } from './types';

/** Keywords whose value is data and not a schema */
const DATA_KEYWORDS = ['default', 'const', 'enum', 'examples'];

export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses one `platforms` or `accessories` entry.
 *
 * @throws {Error} if the text is no valid JSON object with either `platform` or `accessory`
 */
export function parsePluginConfig(text: string): PluginConfig {
    const config: unknown = JSON.parse(text);
    if (!isObject(config) || (!config.platform && !config.accessory)) {
        throw new Error('Either the "platform" or "accessory" property must be set');
    }
    const { platform, accessory } = config;
    if (platform && accessory) {
        throw new Error('Only either the "platform" or "accessory" property may exist');
    }
    if (typeof (platform || accessory) !== 'string') {
        throw new Error('The "platform" or "accessory" property must be a string');
    }
    return config;
}

/**
 * Removes `required: true` and `required: false`, which some plugins use on a property. That is no valid JSON schema, so
 * rjsf rejects each input or fails to render.
 */
function removeInvalidRequired(schema: unknown): unknown {
    if (Array.isArray(schema)) {
        return schema.map(removeInvalidRequired);
    }
    if (!isObject(schema)) {
        return schema;
    }
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema)) {
        if (key === 'required' && typeof value === 'boolean') {
            continue;
        }
        result[key] = DATA_KEYWORDS.includes(key) ? value : removeInvalidRequired(value);
    }
    return result;
}

/**
 * Checks the content of config.schema.json and prepares its schema for rjsf.
 *
 * @throws {Error} if the file does not describe a plugin configuration
 */
export function parsePluginSchema(content: unknown): PluginConfigSchema {
    if (!isObject(content) || !isObject(content.schema)) {
        throw new Error('Invalid schema found');
    }
    const { pluginAlias, pluginType, headerDisplay, footerDisplay } = content;
    if (typeof pluginAlias !== 'string' || !pluginAlias || (pluginType !== 'platform' && pluginType !== 'accessory')) {
        throw new Error('Schema without pluginAlias or pluginType found');
    }
    const schema = removeInvalidRequired(content.schema);
    return {
        pluginAlias,
        pluginType,
        schema: isObject(schema) ? schema : {},
        headerDisplay: typeof headerDisplay === 'string' ? headerDisplay : undefined,
        footerDisplay: typeof footerDisplay === 'string' ? footerDisplay : undefined,
    };
}

/** Sets the type and alias of a new section. An existing section keeps its own, they may differ from the schema. */
export function withPluginAlias(config: PluginConfig, schema: PluginConfigSchema): PluginConfig {
    return config.platform || config.accessory ? config : { ...config, [schema.pluginType]: schema.pluginAlias };
}

/** ms to wait for config.schema.json */
const SCHEMA_TIMEOUT = 10000;

// Modules whose schema could not be fetched, they are not requested again (only kept in memory)
const skipFetchModules = new Set<string>();

/** Loads the schema of a plugin, null if there is none or it cannot be used */
export async function loadPluginSchema(moduleName: string): Promise<PluginConfigSchema | null> {
    if (skipFetchModules.has(moduleName)) {
        return null;
    }
    try {
        const response = await fetch(`https://cdn.jsdelivr.net/npm/${encodeURI(moduleName)}/config.schema.json`, {
            signal: AbortSignal.timeout(SCHEMA_TIMEOUT),
        });
        return parsePluginSchema(await response.json());
    } catch (err) {
        console.error(err);
        skipFetchModules.add(moduleName);
        return null;
    }
}
