import config from '@iobroker/ox-config/oxfmt.config.mjs';

export default {
    ...config,
    ignorePatterns: [
        ...config.ignorePatterns,
        '.*/',
        'admin/',
        'build/',
        'tasks.ts',
        'test/',
        'tmp/',
        'src-admin/build/',
        'src-admin/vite.config.ts',
    ],
};
