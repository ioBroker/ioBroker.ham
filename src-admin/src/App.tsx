import React from 'react';
import { ThemeProvider, StyledEngineProvider } from '@mui/material/styles';
import { Box, CssBaseline } from '@mui/material';

import {
    AdminConnection,
    GenericApp,
    Loader,
    ScrollbarStyles,
    type GenericAppProps,
    type GenericAppState,
} from '@iobroker/gui-components';

import PluginsTable from './Components/PluginsTable';
import type { NativeChange } from './changes';
import type { HamNative } from './types';
import { parseNative, serializeChanges } from './wrapperConfig';

import enLang from './i18n/en.json';
import deLang from './i18n/de.json';
import ruLang from './i18n/ru.json';
import ptLang from './i18n/pt.json';
import nlLang from './i18n/nl.json';
import frLang from './i18n/fr.json';
import itLang from './i18n/it.json';
import esLang from './i18n/es.json';
import plLang from './i18n/pl.json';
import ukLang from './i18n/uk.json';
import zhCnLang from './i18n/zh-cn.json';

export default class App extends GenericApp<GenericAppProps, GenericAppState> {
    private saving: Promise<void> = Promise.resolve();
    private parsedNative: { source: Record<string, any>; config: HamNative } | null = null;

    public constructor(props: GenericAppProps) {
        const extendedProps: GenericAppProps = {
            ...props,
            bottomButtons: false,
            encryptedFields: [],
            translations: {
                en: enLang,
                de: deLang,
                ru: ruLang,
                pt: ptLang,
                nl: nlLang,
                fr: frLang,
                it: itLang,
                es: esLang,
                pl: plLang,
                uk: ukLang,
                'zh-cn': zhCnLang,
            },
            // @ts-expect-error AdminConnection is accepted by GenericApp
            Connection: AdminConnection,
            sentryDSN: window.sentryDSN,
        };
        super(props, extendedProps);
    }

    private getAdapterConfig(): HamNative {
        const native = this.state.native;
        if (this.parsedNative?.source !== native) {
            this.parsedNative = { source: native, config: parseNative(native) };
        }
        return this.parsedNative.config;
    }

    public onConnectionReady(): void {
        void this.socket
            .subscribeObject(this.instanceId, this.onInstanceChanged)
            .catch(e => console.error(`Cannot subscribe to the instance: ${e}`));
    }

    public componentWillUnmount(): void {
        void this.socket
            .unsubscribeObject(this.instanceId, this.onInstanceChanged)
            .catch(e => console.error(`Cannot unsubscribe from the instance: ${e}`));
        super.componentWillUnmount();
    }

    private onInstanceChanged = (_id: string, obj: ioBroker.Object | null | undefined): void => {
        if (obj?.native) {
            this.setState({ native: obj.native });
        }
    };

    /** The changes are applied one after another to the current instance object, so none of them reverts another one */
    private handleChange(change: NativeChange): void {
        this.saving = this.saving
            .then(() => this.saveChange(change))
            .catch(e => this.showError(`Cannot save configuration: ${e}`));
    }

    private async saveChange(change: NativeChange): Promise<void> {
        const obj = await this.socket.getObject(this.instanceId);
        if (!obj) {
            throw new Error(`${this.instanceId} does not exist`);
        }
        const config = parseNative(obj.native);
        if (config.wrapperConfigInvalid) {
            throw new Error('The stored configuration is invalid');
        }
        obj.native = { ...obj.native, ...serializeChanges(change(config)) };
        await this.socket.setObject(this.instanceId, obj);
        this.setState({ native: obj.native });
    }

    public render(): React.JSX.Element {
        if (!this.state.loaded) {
            return (
                <StyledEngineProvider injectFirst>
                    <ThemeProvider theme={this.state.theme}>
                        <CssBaseline />
                        <Loader
                            themeType={this.state.themeType}
                            backgroundColor={this.state.theme.palette.background.default}
                        />
                    </ThemeProvider>
                </StyledEngineProvider>
            );
        }

        return (
            <StyledEngineProvider injectFirst>
                <ThemeProvider theme={this.state.theme}>
                    <CssBaseline />
                    <ScrollbarStyles theme={this.state.theme} />
                    <Box
                        sx={{
                            height: '100%',
                            p: 1,
                            bgcolor: 'background.default',
                            color: 'text.primary',
                        }}
                    >
                        <PluginsTable
                            themeType={this.state.themeType}
                            adapterConfig={this.getAdapterConfig()}
                            socket={this.socket}
                            instanceId={this.instanceId}
                            onChange={change => this.handleChange(change)}
                            showToast={toast => this.showToast(toast)}
                        />
                        {this.renderError()}
                        {this.renderToast()}
                    </Box>
                </ThemeProvider>
            </StyledEngineProvider>
        );
    }
}
