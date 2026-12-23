import { describe, expect, it } from 'vitest';
import { parsePluginConfig, parsePluginSchema, withPluginAlias } from './pluginConfig';

describe('parsePluginConfig', () => {
    it('returns platforms and accessories', () => {
        expect(parsePluginConfig('{ "platform": "P", "a": 1 }')).toEqual({ platform: 'P', a: 1 });
        expect(parsePluginConfig('{ "accessory": "A" }')).toEqual({ accessory: 'A' });
    });

    it('rejects invalid JSON, other values and unclear types', () => {
        expect(() => parsePluginConfig('{')).toThrow(SyntaxError);
        for (const text of ['null', '[]', '{}']) {
            expect(() => parsePluginConfig(text)).toThrow(/must be set/);
        }
        expect(() => parsePluginConfig('{ "platform": "P", "accessory": "A" }')).toThrow(/Only either/);
        expect(() => parsePluginConfig('{ "platform": 5 }')).toThrow(/must be a string/);
    });
});

describe('parsePluginSchema', () => {
    const file = { pluginAlias: 'P', pluginType: 'platform' };

    it('removes boolean "required" on all levels and keeps the lists', () => {
        const { schema } = parsePluginSchema({
            ...file,
            schema: {
                type: 'object',
                required: ['name'],
                properties: {
                    name: { type: 'string', required: true },
                    devices: { type: 'array', items: { properties: { ip: { type: 'string', required: false } } } },
                },
                oneOf: [{ required: true }, { required: ['name'] }],
            },
        });
        expect(schema).toEqual({
            type: 'object',
            required: ['name'],
            properties: {
                name: { type: 'string' },
                devices: { type: 'array', items: { properties: { ip: { type: 'string' } } } },
            },
            oneOf: [{}, { required: ['name'] }],
        });
    });

    it('keeps a property with the name "required" and default values', () => {
        const schema = {
            title: null,
            properties: { required: { type: 'boolean' }, options: { type: 'object', default: { required: true } } },
        };
        expect(parsePluginSchema({ ...file, schema }).schema).toEqual(schema);
    });

    it('returns the header and footer texts', () => {
        const texts = { headerDisplay: 'Header', footerDisplay: 'Footer' };
        expect(parsePluginSchema({ ...file, schema: {}, ...texts })).toEqual({ ...file, schema: {}, ...texts });
        const invalid = parsePluginSchema({ ...file, schema: {}, headerDisplay: 1, footerDisplay: {} });
        expect(invalid.headerDisplay).toBeUndefined();
        expect(invalid.footerDisplay).toBeUndefined();
    });

    it('rejects files without schema, alias or known type', () => {
        for (const content of [
            null,
            { ...file, pluginAlias: '', schema: {} },
            file,
            { ...file, schema: {}, pluginType: 'x' },
            { pluginType: 'platform', schema: {} },
        ]) {
            expect(() => parsePluginSchema(content)).toThrow();
        }
    });
});

describe('withPluginAlias', () => {
    it('sets the alias of a new section and keeps the one of an existing section', () => {
        const schema = parsePluginSchema({ pluginAlias: 'P', pluginType: 'platform', schema: {} });
        expect(withPluginAlias({ a: 1 }, schema)).toEqual({ a: 1, platform: 'P' });
        expect(withPluginAlias({ platform: 'homebridge-p.P' }, schema)).toEqual({ platform: 'homebridge-p.P' });
        expect(withPluginAlias({ accessory: 'A' }, schema)).toEqual({ accessory: 'A' });
    });
});
