import fs from 'fs';
import { getSpecifierName, parseModule } from './parseModule.js';
import type { Statement } from './parseModule.js';

export type ExportInfo = { name: string; local?: string; isReexport?: boolean; module?: string };

type NamedExport = Extract<Statement, { type: 'ExportNamedDeclaration' }>;
type Declaration = NonNullable<NamedExport['declaration']>;
type Binding = Extract<Declaration, { type: 'VariableDeclaration' }>['declarations'][number]['id'];
type Property = Extract<Extract<Binding, { type: 'ObjectPattern' }>['properties'][number], { type: 'ObjectProperty' }>;

/** Names bound by the left side of a declaration: `X`, `[A, B = 1]`, `{ C, d: D, ...rest }`. */
function getBoundNames(node: Binding | Property['value']): string[] {
  if (node.type === 'Identifier') return [node.name];
  if (node.type === 'AssignmentPattern') return getBoundNames(node.left);
  if (node.type === 'RestElement') return getBoundNames(node.argument);
  if (node.type === 'ArrayPattern') {
    return node.elements.flatMap((element) => (element ? getBoundNames(element) : []));
  }
  if (node.type === 'ObjectPattern') {
    return node.properties.flatMap((property) =>
      getBoundNames(property.type === 'ObjectProperty' ? property.value : property)
    );
  }
  return [];
}

function getDeclaredNames(node: Declaration): string[] {
  if (node.type === 'VariableDeclaration') {
    return node.declarations.flatMap((declaration) => getBoundNames(declaration.id));
  }
  if (
    node.type === 'ClassDeclaration' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'TSDeclareFunction' ||
    node.type === 'TSEnumDeclaration' ||
    node.type === 'TSInterfaceDeclaration'
  ) {
    return node.id ? [node.id.name] : [];
  }
  return [];
}

function handleNamedExport(node: NamedExport): ExportInfo[] {
  if (node.declaration) return getDeclaredNames(node.declaration).map((name) => ({ name }));

  const module = node.source?.value;
  return node.specifiers.flatMap((specifier) =>
    specifier.type === 'ExportSpecifier'
      ? [
          {
            name: getSpecifierName(specifier.exported),
            local: getSpecifierName(specifier.local),
            isReexport: module !== undefined,
            module,
          },
        ]
      : []
  );
}

export function parseExportsFromFile(filePath: string): ExportInfo[] {
  try {
    return parseModule(fs.readFileSync(filePath, 'utf8'), filePath).flatMap((node): ExportInfo[] => {
      if (node.type === 'ExportNamedDeclaration') return handleNamedExport(node);
      if (node.type === 'ExportAllDeclaration') return [{ name: '*', isReexport: true, module: node.source.value }];
      if (node.type === 'ExportDefaultDeclaration') return [{ name: 'default' }];
      return [];
    });
  } catch {
    return [];
  }
}
