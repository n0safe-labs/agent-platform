import ts from 'typescript';

/**
 * A static check of Nest's dependency injection, read from the source with the TypeScript compiler. Nest only finds a missing
 * provider, a module that does not export what another imports, or a constructor argument that cannot be injected (a function
 * or an interface) when the API STARTS, and unit tests build services by hand, so nothing else catches them before a deploy.
 *
 * It follows `@Module({ imports, providers, controllers, exports })`: a class's constructor arguments must each be provided by
 * its own module, exported by a module it imports (a module re-exporting another counts), or come from a `@Global()` module.
 * Dynamic modules from packages (`ScheduleModule.forRoot()`) are opaque: arguments whose class lives in node_modules are not
 * checked in a module that imports one.
 */
export interface DiProblem {
    module: string;
    provider: string;
    parameter: string;
    reason: string;
}

interface ModuleInfo {
    name: string;
    node: ts.ClassDeclaration;
    imports: string[];
    providers: Set<string>;
    controllers: string[];
    exports: string[];
    global: boolean;
    opaque: boolean;
    factories: Array<{ token: string; inject: Array<{ key: string; optional: boolean }> }>;
}

const CORE_TOKENS = new Set(['ModuleRef', 'Reflector', 'HttpAdapterHost', 'ApplicationConfig', 'LazyModuleLoader', 'DiscoveryService']);

export function checkDiGraph(tsconfigPath: string, entry = 'AppModule'): DiProblem[] {
    const config = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, tsconfigPath.replace(/[^/]+$/, ''));
    const program = ts.createProgram({ rootNames: parsed.fileNames.filter((file) => !/\.spec\.ts$|\/e2e\//.test(file)), options: parsed.options });
    const checker = program.getTypeChecker();

    const decoratorName = (decorator: ts.Decorator): string | null => {
        const expression = decorator.expression;
        if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) return expression.expression.text;
        if (ts.isIdentifier(expression)) return expression.text;
        return null;
    };
    const decoratorsOf = (node: ts.Node): ts.Decorator[] => (ts.canHaveDecorators(node) ? [...(ts.getDecorators(node) ?? [])] : []);

    /** The class a name refers to (through imports), or null when it is not a class. */
    const classOf = (node: ts.Node): ts.ClassDeclaration | null => {
        let symbol = checker.getSymbolAtLocation(node);
        if (!symbol) return null;
        if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        const declaration = symbol.declarations?.find(ts.isClassDeclaration);
        return declaration ?? null;
    };
    const keyOf = (node: ts.Node): string | null => {
        if (ts.isStringLiteralLike(node)) return `"${node.text}"`;
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'forwardRef') {
            const inner = node.arguments[0];
            if (inner && ts.isArrowFunction(inner)) return keyOf(inner.body);
        }
        if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
            const cls = classOf(ts.isPropertyAccessExpression(node) ? node.name : node);
            if (cls?.name) return cls.name.text;
            let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
            if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
            return symbol ? symbol.getName() : node.getText();
        }
        return null;
    };
    const isExternal = (node: ts.Node | undefined) => Boolean(node && node.getSourceFile().fileName.includes('/node_modules/'));

    const modules = new Map<string, ModuleInfo>();
    const classes = new Map<string, ts.ClassDeclaration>();
    for (const source of program.getSourceFiles()) {
        if (source.fileName.includes('/node_modules/')) continue;
        ts.forEachChild(source, function visit(node) {
            if (ts.isClassDeclaration(node) && node.name) {
                classes.set(node.name.text, node);
                const decorators = decoratorsOf(node);
                const moduleDecorator = decorators.find((decorator) => decoratorName(decorator) === 'Module');
                if (moduleDecorator) {
                    const call = moduleDecorator.expression;
                    const args = ts.isCallExpression(call) ? call.arguments[0] : undefined;
                    const info: ModuleInfo = { name: node.name.text, node, imports: [], providers: new Set(), controllers: [], exports: [], global: decorators.some((d) => decoratorName(d) === 'Global'), opaque: false, factories: [] };
                    if (args && ts.isObjectLiteralExpression(args)) {
                        for (const property of args.properties) {
                            if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) || !ts.isArrayLiteralExpression(property.initializer)) {
                                if (ts.isSpreadAssignment(property)) info.opaque = true;
                                continue;
                            }
                            const field = property.name.text;
                            for (const element of property.initializer.elements) {
                                if (ts.isSpreadElement(element)) {
                                    info.opaque = true;
                                    continue;
                                }
                                if (field === 'imports') {
                                    // `X.forRoot()` and friends: a dynamic module. Ours are named by X; packages' are opaque.
                                    if (ts.isCallExpression(element) && ts.isPropertyAccessExpression(element.expression)) {
                                        const target = classOf(element.expression.expression);
                                        if (!target || isExternal(target)) info.opaque = true;
                                        else info.imports.push(target.name!.text);
                                    } else {
                                        const target = ts.isIdentifier(element) ? classOf(element) : null;
                                        const key = keyOf(element);
                                        if (target && isExternal(target)) info.opaque = true;
                                        else if (key) info.imports.push(key);
                                    }
                                } else if (field === 'providers') {
                                    if (ts.isObjectLiteralExpression(element)) {
                                        const get = (name: string) => element.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === name);
                                        const token = get('provide') ? keyOf(get('provide')!.initializer) : null;
                                        if (token) {
                                            info.providers.add(token);
                                            const inject = get('inject');
                                            if (inject && ts.isArrayLiteralExpression(inject.initializer)) {
                                                info.factories.push({
                                                    token,
                                                    inject: inject.initializer.elements.map((item) => {
                                                        if (ts.isObjectLiteralExpression(item)) {
                                                            const tokenProp = item.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'token');
                                                            return { key: tokenProp ? (keyOf(tokenProp.initializer) ?? '?') : '?', optional: true };
                                                        }
                                                        return { key: keyOf(item) ?? '?', optional: false };
                                                    }),
                                                });
                                            }
                                            const useClass = get('useClass');
                                            if (useClass) {
                                                const key = keyOf(useClass.initializer);
                                                if (key) info.controllers.push(key);
                                            }
                                        }
                                    } else {
                                        const key = keyOf(element);
                                        if (key) info.providers.add(key);
                                    }
                                } else if (field === 'controllers') {
                                    const key = keyOf(element);
                                    if (key) info.controllers.push(key);
                                } else if (field === 'exports') {
                                    const key = keyOf(element);
                                    if (key) info.exports.push(key);
                                }
                            }
                        }
                    }
                    modules.set(info.name, info);
                }
            }
            ts.forEachChild(node, visit);
        });
    }

    // What a module makes visible to the ones that import it: its exported providers, and what the modules it re-exports expose.
    const exposed = (name: string, seen = new Set<string>()): Set<string> => {
        const out = new Set<string>();
        const module = modules.get(name);
        if (!module || seen.has(name)) return out;
        seen.add(name);
        for (const key of module.exports) {
            if (modules.has(key)) for (const inner of exposed(key, seen)) out.add(inner);
            else out.add(key);
        }
        return out;
    };
    const globals = new Set<string>();
    for (const module of modules.values()) if (module.global) for (const key of exposed(module.name)) globals.add(key);

    const reachable = new Set<string>();
    const walk = (name: string) => {
        if (reachable.has(name) || !modules.has(name)) return;
        reachable.add(name);
        for (const imported of modules.get(name)!.imports) walk(imported);
    };
    walk(entry);
    for (const module of modules.values()) if (module.global) walk(module.name);

    const problems: DiProblem[] = [];
    for (const name of reachable) {
        const module = modules.get(name)!;
        const visible = new Set<string>([...module.providers, ...globals, ...CORE_TOKENS]);
        for (const imported of module.imports) for (const key of exposed(imported)) visible.add(key);

        const check = (provider: string, parameter: string, key: string | null, why?: string) => {
            if (why) problems.push({ module: name, provider, parameter, reason: why });
            else if (key && !visible.has(key)) problems.push({ module: name, provider, parameter, reason: `"${key}" is not provided by ${name}, nor exported by a module it imports, nor global` });
        };

        for (const factory of module.factories) {
            for (const item of factory.inject) if (!item.optional && item.key !== '?') check(`factory of ${factory.token}`, item.key, item.key);
        }
        for (const providerName of [...module.providers, ...module.controllers]) {
            const cls = classes.get(providerName);
            if (!cls) continue;
            const constructor = cls.members.find(ts.isConstructorDeclaration);
            if (!constructor) continue;
            for (const parameter of constructor.parameters) {
                const label = parameter.name.getText();
                const decorators = decoratorsOf(parameter);
                if (decorators.some((d) => decoratorName(d) === 'Optional')) continue;
                const inject = decorators.find((d) => decoratorName(d) === 'Inject');
                if (inject) {
                    const arg = ts.isCallExpression(inject.expression) ? inject.expression.arguments[0] : undefined;
                    const token = arg ? keyOf(arg) : null;
                    if (token) check(providerName, label, token);
                    continue;
                }
                const type = parameter.type;
                if (!type) continue;
                if (!ts.isTypeReferenceNode(type)) {
                    check(providerName, label, null, `type "${type.getText()}" cannot be injected (add @Inject(token) or @Optional())`);
                    continue;
                }
                const target = classOf(type.typeName);
                if (!target) {
                    check(providerName, label, null, `"${type.getText()}" is not a class: an interface or alias cannot be injected without @Inject(token)`);
                    continue;
                }
                if (module.opaque && isExternal(target)) continue;
                check(providerName, label, target.name!.text);
            }
        }
    }
    return problems;
}
