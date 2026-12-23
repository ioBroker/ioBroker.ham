import React, { useEffect, useRef, useState } from 'react';
import AceEditor from 'react-ace';
import ReactMarkdown, { type Components } from 'react-markdown';
import Form from '@rjsf/mui';
import type CoreForm from '@rjsf/core';
import validator from '@rjsf/validator-ajv8';
import type { RJSFValidationError } from '@rjsf/utils';

import {
    Backdrop,
    Box,
    Button,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControl,
    Grid,
    IconButton,
    InputLabel,
    MenuItem,
    Select,
    ToggleButton,
    ToggleButtonGroup,
    Tooltip,
    Typography,
} from '@mui/material';
import {
    Add as AddIcon,
    Check as CheckIcon,
    Close as CloseIcon,
    Code as CodeIcon,
    HelpOutlineOutlined as ReadmeIcon,
    ListAlt as FormIcon,
} from '@mui/icons-material';

import 'ace-builds/src-noconflict/mode-json';
import 'ace-builds/src-noconflict/theme-clouds_midnight';
import 'ace-builds/src-noconflict/theme-github';
import 'ace-builds/src-noconflict/ext-language_tools';

import { I18n, type ThemeType } from '@iobroker/gui-components';

import { TabCache } from '../TabCache';
import { loadPluginSchema, parsePluginConfig, withPluginAlias } from '../pluginConfig';
import type { PluginConfig, PluginConfigSchema, TabCacheData, WrapperConfig } from '../types';

export interface ConfigDialogResult {
    section: PluginConfig;
    /** The replaced section, undefined for a new one */
    oldSection?: PluginConfig;
}

interface ConfigDialogProps {
    moduleName: string;
    isNew: boolean;
    readme?: string;
    wrapperConfig: WrapperConfig;
    cache: TabCacheData;
    /** Called without result if the dialog was canceled */
    onClose: (result?: ConfigDialogResult) => void;
    themeType: ThemeType;
}

/** Text of a section in the selection */
function getSectionLabel(section: PluginConfig): string {
    const { type, alias } = TabCache.getTypeAndAlias(section);
    return `${type}: ${alias}${typeof section.name === 'string' ? ` (${section.name})` : ''}`;
}

const markdownComponents: Components = {
    a: ({ node: _node, ...props }) => (
        <a
            {...props}
            target="_blank"
            rel="noreferrer"
        />
    ),
};

// remove all errors that come from the schema definitions
const transformErrors = (errors: RJSFValidationError[]): RJSFValidationError[] =>
    errors.filter(e => !e.schemaPath || !e.schemaPath.startsWith('#/definitions/'));

export default function ConfigDialog({
    moduleName,
    isNew,
    readme,
    wrapperConfig,
    cache,
    onClose,
    themeType,
}: ConfigDialogProps): React.JSX.Element {
    const [tabCache] = useState(() => new TabCache(cache));
    const [loading, setLoading] = useState(true);
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState(moduleName);
    const [configSchema, setConfigSchema] = useState<PluginConfigSchema | null>(null);
    const [showForm, setShowForm] = useState(false);
    const [config, setConfig] = useState<PluginConfig | undefined>(undefined);
    const [text, setText] = useState('');
    const [inputError, setInputError] = useState<string | undefined>(undefined);

    /** The section that is edited, undefined for a new one */
    const [section, setSection] = useState<PluginConfig | undefined>(undefined);
    const [choice, setChoice] = useState<PluginConfig[] | null>(null);
    const [selectedIndex, setSelectedIndex] = useState<number | ''>('');

    const dialogContentRef = useRef<HTMLDivElement>(null);
    const formRef = useRef<CoreForm>(null);
    const aceTheme = themeType === 'dark' ? 'clouds_midnight' : 'github';

    const handleJsonChange = (newText: string): void => {
        let error: string | undefined;
        try {
            setConfig(parsePluginConfig(newText));
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        }
        setText(newText);
        setInputError(error);
    };

    const withSchemaAlias = (pluginConfig: PluginConfig = {}): PluginConfig =>
        configSchema
            ? withPluginAlias(pluginConfig, {
                  ...configSchema,
                  pluginAlias: tabCache.getNewAlias(moduleName, configSchema),
              })
            : pluginConfig;

    /** Opens the dialog in JSON mode */
    const openAsText = (textConfig: unknown): void => {
        setConfigSchema(null);
        setShowForm(false);
        setTitle(moduleName);
        setConfig(undefined);
        setOpen(true);
        setLoading(false);
        handleJsonChange(JSON.stringify(textConfig, null, 4));
    };

    /** Opens a section (undefined: a new one) in the form, without schema in JSON mode */
    const openSection = (newSection: PluginConfig | undefined, schema: PluginConfigSchema | null): void => {
        setChoice(null);
        setSection(newSection);
        if (!schema) {
            openAsText(newSection || {});
            return;
        }
        setShowForm(true);
        setTitle(schema.pluginAlias);
        setConfig(newSection || {});
        setOpen(true);
        setLoading(false);
    };

    useEffect(() => {
        const load = async (): Promise<void> => {
            const schema = await loadPluginSchema(moduleName);
            setConfigSchema(schema);
            const ownSections = tabCache.resolveConfigs(moduleName, wrapperConfig, schema);
            if (!isNew && ownSections.length === 1) {
                openSection(ownSections[0], schema);
                return;
            }
            const sections =
                isNew || ownSections.length
                    ? ownSections
                    : [
                          ...tabCache.findUnassigned('platform', wrapperConfig),
                          ...tabCache.findUnassigned('accessory', wrapperConfig),
                      ];
            if (!sections.length) {
                openSection(undefined, schema);
                return;
            }
            setChoice(sections);
            setLoading(false);
        };
        void load();
        // load the schema only once, when the dialog is opened
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!showForm || !configSchema) {
            return;
        }
        // rjsf renders an "unsupported-field" if the schema cannot be handled: switch to the text mode
        const timer = setTimeout(() => {
            if (dialogContentRef.current?.querySelector('.unsupported-field')) {
                console.error('Unsupported schema, switching to text mode');
                openAsText(withSchemaAlias(config));
            }
        }, 0);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showForm, configSchema]);

    const handleDisplayMode = (value: string | null): void => {
        if (value === 'form') {
            // config already contains the new value
            setShowForm(true);
        } else if (value === 'text') {
            setShowForm(false);
            handleJsonChange(JSON.stringify(withSchemaAlias(config), null, 4));
        }
    };

    const handleClose = (): void => {
        setOpen(false);
        setChoice(null);
        onClose();
    };

    const handleSave = (requireValidation: boolean): void => {
        if (showForm && requireValidation) {
            // this triggers onSubmit() if the validation passes
            formRef.current?.submit();
            return;
        }

        setOpen(false);

        onClose({ section: showForm ? withSchemaAlias(config) : parsePluginConfig(text), oldSection: section });
    };

    return (
        <>
            <Backdrop
                open={loading}
                sx={{ zIndex: 2000 }}
            >
                <CircularProgress color="inherit" />
            </Backdrop>

            <Dialog
                maxWidth="md"
                fullWidth
                open={!!choice}
            >
                <DialogTitle>{I18n.t('Select config for %s', moduleName)}</DialogTitle>
                <DialogContent>
                    <Typography sx={{ mb: 2 }}>{I18n.t('select_config_note_%s', moduleName)}</Typography>
                    <Grid
                        container
                        spacing={2}
                    >
                        <Grid size={12}>
                            <FormControl
                                fullWidth
                                variant="standard"
                            >
                                <InputLabel>{I18n.t('Name')}</InputLabel>
                                <Select
                                    variant="standard"
                                    value={selectedIndex}
                                    onChange={e => setSelectedIndex(e.target.value)}
                                >
                                    {choice?.map((c, i) => (
                                        <MenuItem
                                            key={i}
                                            value={i}
                                        >
                                            {getSectionLabel(c)}
                                        </MenuItem>
                                    ))}
                                </Select>
                            </FormControl>
                        </Grid>
                        <Grid size={12}>
                            <InputLabel shrink>{I18n.t('Preview')}</InputLabel>
                            <AceEditor
                                mode="json"
                                theme={aceTheme}
                                name="preview_json"
                                width="100%"
                                height="250px"
                                readOnly
                                value={
                                    JSON.stringify(selectedIndex === '' ? choice : choice?.[selectedIndex], null, 4) ??
                                    ''
                                }
                                editorProps={{ $blockScrolling: true }}
                            />
                        </Grid>
                    </Grid>
                </DialogContent>
                <DialogActions>
                    <Button
                        variant="contained"
                        color="primary"
                        onClick={() => selectedIndex !== '' && openSection(choice?.[selectedIndex], configSchema)}
                        disabled={selectedIndex === ''}
                        startIcon={<CheckIcon />}
                    >
                        {I18n.t('Select')}
                    </Button>
                    <Button
                        variant="contained"
                        color="grey"
                        onClick={() => openSection(undefined, configSchema)}
                        startIcon={<AddIcon />}
                    >
                        {I18n.t('New configuration')}
                    </Button>
                    <Button
                        variant="contained"
                        color="grey"
                        onClick={handleClose}
                        startIcon={<CloseIcon />}
                    >
                        {I18n.t('Cancel')}
                    </Button>
                </DialogActions>
            </Dialog>

            <Dialog
                fullWidth
                maxWidth="md"
                open={open}
            >
                <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <Box sx={{ flex: 1 }}>{I18n.t('Configure %s', title)}</Box>
                    <ToggleButtonGroup
                        size="small"
                        value={showForm ? 'form' : 'text'}
                        exclusive
                        onChange={(_e, value: string | null) => handleDisplayMode(value)}
                    >
                        <ToggleButton value="text">
                            <Tooltip title={I18n.t('JSON Source')}>
                                <CodeIcon fontSize="small" />
                            </Tooltip>
                        </ToggleButton>
                        <ToggleButton
                            value="form"
                            disabled={!configSchema || !!inputError}
                        >
                            <Tooltip title={I18n.t('Form')}>
                                <FormIcon fontSize="small" />
                            </Tooltip>
                        </ToggleButton>
                    </ToggleButtonGroup>
                    {readme ? (
                        <Tooltip title={I18n.t('Readme')}>
                            <IconButton
                                size="small"
                                href={readme}
                                target="_blank"
                                rel="noreferrer"
                            >
                                <ReadmeIcon />
                            </IconButton>
                        </Tooltip>
                    ) : null}
                </DialogTitle>
                <DialogContent
                    ref={dialogContentRef}
                    dividers
                >
                    {configSchema?.headerDisplay ? (
                        <Typography component="div">
                            <ReactMarkdown components={markdownComponents}>{configSchema.headerDisplay}</ReactMarkdown>
                        </Typography>
                    ) : null}
                    {showForm && configSchema ? (
                        <Box sx={{ minHeight: 550 }}>
                            <Form
                                ref={formRef}
                                schema={configSchema.schema}
                                formData={config || {}}
                                validator={validator}
                                uiSchema={{ 'ui:submitButtonOptions': { norender: true } }}
                                onChange={({ formData }) => setConfig(formData as PluginConfig)}
                                onSubmit={() => handleSave(false)}
                                onError={() => dialogContentRef.current?.scrollTo(0, 0)}
                                transformErrors={transformErrors}
                            />
                        </Box>
                    ) : null}
                    {!showForm ? (
                        <AceEditor
                            mode="json"
                            onChange={handleJsonChange}
                            name="edit_json"
                            width="100%"
                            height="550px"
                            theme={aceTheme}
                            value={text}
                            editorProps={{ $blockScrolling: true }}
                            setOptions={{
                                enableBasicAutocompletion: true,
                                enableLiveAutocompletion: true,
                            }}
                        />
                    ) : null}
                </DialogContent>
                <DialogActions>
                    <Box sx={{ flex: 1, pl: 2 }}>
                        {inputError ? (
                            <Typography color="error">{inputError}</Typography>
                        ) : configSchema?.footerDisplay ? (
                            <Typography component="div">
                                <ReactMarkdown components={markdownComponents}>
                                    {configSchema.footerDisplay.replace(/<i class=[^<]+<\/i>/, '')}
                                </ReactMarkdown>
                            </Typography>
                        ) : null}
                    </Box>
                    <Button
                        variant="contained"
                        color="primary"
                        onClick={() => handleSave(true)}
                        disabled={!!inputError}
                        startIcon={<CheckIcon />}
                    >
                        {I18n.t('Save')}
                    </Button>
                    <Button
                        variant="contained"
                        color="grey"
                        onClick={handleClose}
                        startIcon={<CloseIcon />}
                    >
                        {I18n.t('Cancel')}
                    </Button>
                </DialogActions>
            </Dialog>
        </>
    );
}
