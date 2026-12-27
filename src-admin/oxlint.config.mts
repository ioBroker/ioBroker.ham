import { reactConfig } from '@iobroker/ox-config';

export default {
    ...reactConfig,
    // Oxlint accepts options only in the root config
    options: undefined,
    ignorePatterns: ['build/', 'vite.config.ts'],
    rules: {
        'jsdoc/require-param': 'off',
        'react/set-state-in-effect': 'off',
    },
};
