import nunjucks from 'nunjucks';
import { template } from '../bbt/template.env';
import { findBatchDestinationCollisions, validateDestination } from './engine';

// Nunjucks exposes these compiler components as part of its package. The normal
// template environment is retained; only Output expressions are instrumented.
// Conditions, loops and filters therefore evaluate once with the original data.
const parser = require('nunjucks/src/parser') as any;
const transformer = require('nunjucks/src/transformer') as any;
const compiler = require('nunjucks/src/compiler') as any;
const nodes = require('nunjucks/src/nodes') as any;

export interface DestinationResult {
  path: string | null;
  error: string | null;
  rendered: string | null;
}

const COMPONENT_FILTER = '__zotero_destination_component';
// Nunjucks installs a broad built-in filter set by default. Expose only the
// small subset reviewed for destination rendering; for example, filters such
// as `random` would make planning nondeterministic and are not needed here.
const QUALIFIED_BUILTIN_FILTERS = [
  'default', 'd', 'upper', 'lower', 'title', 'trim', 'replace', 'length',
  'first', 'last', 'string', 'escape', 'forceescape', 'safe', 'join',
];
// Only filters reviewed as pure with respect to their input are exposed here.
// setAttribute mutates dictionaries and is intentionally available only to the
// existing content-template environment.
const QUALIFIED_CONTENT_FILTERS = ['filterby', 'format'];
const ALLOWED_AST_NODES = new Set([
  'Root', 'NodeList', 'Output', 'TemplateData', 'If', 'InlineIf', 'For',
  'Set', 'Capture', 'Symbol', 'Literal', 'Group', 'Array', 'Pair', 'Dict',
  'LookupVal', 'Filter', 'KeywordArgs', 'Compare', 'CompareOperand',
  'In', 'Is', 'Or', 'And', 'Not', 'Add', 'Concat', 'Sub', 'Mul', 'Div',
  'FloorDiv', 'Mod', 'Pow', 'Neg', 'Pos',
]);

const componentFilter = (value: unknown) => {
  if (value === null || value === undefined) {
    throw new Error('A destination expression evaluated to null or undefined');
  }
  const rendered = String(value);
  if (/[\\/]/.test(rendered)) throw new Error('A dynamic Nunjucks output introduced a path separator');
  return rendered;
};

function destinationEnvironment(): nunjucks.Environment {
  const source = template as any;
  const environment = new nunjucks.Environment(undefined, {
    ...source.opts,
    autoescape: false,
    throwOnUndefined: true,
  });
  const filters = (environment as any).filters as Record<string, unknown>;
  for (const name of Object.keys(filters)) {
    if (!QUALIFIED_BUILTIN_FILTERS.includes(name)) delete filters[name];
  }
  // Copy only synchronous filters into a private environment. Destination
  // qualification never mutates the shared content-template environment.
  for (const name of QUALIFIED_CONTENT_FILTERS) {
    const filter = source.filters[name];
    if (typeof filter === 'function' && !source.asyncFilters?.[name]) {
      environment.addFilter(name, filter as (...args: any[]) => unknown);
    }
  }
  environment.addFilter(COMPONENT_FILTER, componentFilter);
  return environment;
}

function compileDestination(source: string): nunjucks.Template {
  const env = destinationEnvironment() as any;
  const ast = transformer.transform(
    parser.parse(source, [], env.opts),
    env.asyncFilters,
    '<zotero destination>'
  );
  const qualifyAndWrap = (node: any): void => {
    if (!node || typeof node !== 'object') return;
    if (!(node instanceof nodes.Node) || !ALLOWED_AST_NODES.has(node.typename)) {
      throw new Error(`Nunjucks AST construct ${node.typename ?? 'unknown'} is not qualified for destination safety`);
    }
    if (node instanceof nodes.Output) {
      node.children = node.children.map((child: any) => {
        if (child instanceof nodes.TemplateData) return child;
        const name = new nodes.Symbol(child.lineno, child.colno, COMPONENT_FILTER);
        return new nodes.Filter(child.lineno, child.colno, name, new nodes.NodeList(child.lineno, child.colno, [child]));
      });
    }
    if (node instanceof nodes.Node) node.iterFields((value: any) => {
      if (Array.isArray(value)) value.forEach(qualifyAndWrap);
      else qualifyAndWrap(value);
    });
  };
  qualifyAndWrap(ast);
  const emitter = new compiler.Compiler('<zotero destination>', env.opts.throwOnUndefined);
  emitter.compile(ast);
  const props = new Function(emitter.getCode())(); // Nunjucks compiles templates this way.
  const Template = (nunjucks as any).Template;
  return new Template({ type: 'code', obj: props }, env, '<zotero destination>', true) as nunjucks.Template;
}

function renderDestination(source: string, data: Record<string, unknown>): Promise<string> {
  // This filter runs only on values that Nunjucks is about to emit. It sees the
  // result of the complete expression/filter chain, without changing values
  // used by conditionals or loops. Literal template separators remain allowed.
  return new Promise((resolve, reject) => {
    try {
      compileDestination(source).render(data, (error: Error | null, output: string) => error ? reject(error) : resolve(output));
    } catch (error) {
      reject(error);
    }
  });
}

export async function resolveDestination(
  root: string,
  outputPathTemplate: string,
  templateData: Record<string, unknown>
): Promise<DestinationResult> {
  if (root.startsWith('/') || /^[A-Za-z]:/.test(root) || root.split('/').some((part) => part === '..' || part === '.')) {
    return { path: null, error: 'Repository root must be a configured vault-relative path', rendered: null };
  }
  if (!outputPathTemplate) return { path: null, error: 'Output path template is empty', rendered: null };
  try {
    const rendered = await renderDestination(outputPathTemplate, templateData);
    const result = validateDestination(root, rendered);
    return { ...result, rendered };
  } catch (error) {
    return { path: null, error: `Output path template failed: ${String(error)}`, rendered: null };
  }
}

export { findBatchDestinationCollisions };
