import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createDefu } from 'defu';
import ServerlessError from 'serverless-lift/dist/src/utils/error.js';
import { parse } from 'yaml';
import type { Serverless } from '../types/serverless';
import { cloudformationTags } from '../utils/cloudformation-schema';

const MODULE_DEFINITION = {
    type: 'object',
    properties: {
        type: { const: 'module' },
        path: { type: 'string' },
        overrides: { type: 'object' },
    },
    required: ['path'],
    additionalProperties: false,
} as const;

type ConstructSchema = {
    type: 'object';
    [key: string]: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const validateConfig = (
    config: Record<string, unknown>,
    moduleConfig: Record<string, unknown>,
    overrides: Record<string, unknown>,
) => {
    for (const source of [config, moduleConfig, overrides]) {
        if (isRecord(source.provider)) {
            if ('iamManagedPolicies' in source.provider) {
                throw new ServerlessError(
                    "'provider.iamManagedPolicies' is not supported. Use 'provider.iam.role.managedPolicies' instead.",
                    'LIFT_INVALID_CONSTRUCT_CONFIGURATION',
                );
            }

            if ('iamRoleStatements' in source.provider) {
                throw new ServerlessError(
                    "'provider.iamRoleStatements' is not supported. Use 'provider.iam.role.statements' instead.",
                    'LIFT_INVALID_CONSTRUCT_CONFIGURATION',
                );
            }
        }

        if (Array.isArray(source.resources)) {
            throw new ServerlessError(
                "The array form of 'resources' is not supported. Use the object form instead.",
                'LIFT_INVALID_CONSTRUCT_CONFIGURATION',
            );
        }

        if (source !== config && 'constructs' in source) {
            throw new ServerlessError(
                "'constructs' is not supported in modules.",
                'LIFT_INVALID_CONSTRUCT_CONFIGURATION',
            );
        }
    }
};

const replaceDefu = createDefu((obj, key, value) => {
    if (Array.isArray(obj[key]) && Array.isArray(value)) {
        obj[key] = value;

        return true;
    }
});

const defu = createDefu((obj, key, value, namespace) => {
    if (
        namespace === 'provider.iam.role' &&
        (key === 'managedPolicies' || key === 'statements')
    ) {
        return;
    }

    if (namespace === 'resources.Resources' && Object.hasOwn(obj, key)) {
        throw new ServerlessError(
            `'resources.Resources.${String(key)}' is already defined.`,
            'LIFT_INVALID_CONSTRUCT_CONFIGURATION',
        );
    }

    if (Array.isArray(obj[key]) && Array.isArray(value)) {
        obj[key] = value;

        return true;
    }
});

export class Module {
    public static type = 'module';
    public static schema: ConstructSchema = MODULE_DEFINITION;

    protected static path?: string;

    static initialize(serverless: Serverless) {
        const config = serverless.configurationInput;

        if (!isRecord(config.constructs)) {
            return;
        }

        for (const [id, construct] of Object.entries(config.constructs)) {
            if (!isRecord(construct) || construct.type !== this.type) {
                continue;
            }

            const path = this.path ?? String(construct.path);
            const file = statSync(path).isDirectory()
                ? join(path, 'index.yml')
                : path;

            const moduleConfig = parse(readFileSync(file, 'utf-8'), {
                customTags: cloudformationTags,
            });

            if (!isRecord(moduleConfig)) {
                continue;
            }

            const overrides = isRecord(construct.overrides)
                ? construct.overrides
                : {};

            validateConfig(config, moduleConfig, overrides);

            if (
                isRecord(config.lift) &&
                config.lift.automaticPermissions === false &&
                isRecord(moduleConfig.provider) &&
                isRecord(moduleConfig.provider.iam) &&
                isRecord(moduleConfig.provider.iam.role)
            ) {
                delete moduleConfig.provider.iam.role.statements;
                delete moduleConfig.provider.iam.role.managedPolicies;
            }

            const { [id]: _, ...constructs } = config.constructs;

            const merged = replaceDefu(
                overrides,
                defu({ ...config, constructs }, moduleConfig),
            );

            for (const [key, value] of Object.entries(merged)) {
                serverless.extendConfiguration([key], value);
            }
        }
    }

    static create() {
        return {};
    }
}
