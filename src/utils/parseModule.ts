import { parse } from '@babel/parser';
import type { ParserPlugin } from '@babel/parser';

export type Statement = ReturnType<typeof parse>['program']['body'][number];

/**
 * Top-level statements of a TypeScript or JavaScript module.
 * Throws a SyntaxError when the code cannot be read at all.
 */
export function parseModule(code: string, fileName: string): Statement[] {
  const plugins: ParserPlugin[] = ['decorators-legacy'];
  if (/\.tsx?$/.test(fileName)) plugins.push('typescript');
  // In .ts `<T>value` is a type assertion, not JSX
  if (!fileName.endsWith('.ts')) plugins.push('jsx');

  return parse(code, { attachComment: false, errorRecovery: true, plugins, sourceType: 'module' }).program.body;
}

/** The name in an import or export specifier as it is written in code: `name`, or `"any string"`. */
export function getSpecifierName(
  node: { type: 'Identifier'; name: string } | { type: 'StringLiteral'; value: string }
) {
  return node.type === 'Identifier' ? node.name : JSON.stringify(node.value);
}
