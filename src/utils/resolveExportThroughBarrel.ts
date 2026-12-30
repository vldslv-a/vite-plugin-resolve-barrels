import fs from 'fs';
import path from 'path';
import { isRelativeImport } from './isRelativeImport.js';
import { parseExportsFromFile } from './parseExportsFromFile.js';
import { resolveModuleFile } from './resolveModuleFile.js';
import type { ExportInfo } from './parseExportsFromFile.js';

type ResolveResult = { resolved: string; importName: string; external?: boolean };

/** Follows an export that `file` names itself. `null`: no import can point at it directly. */
function followNamedExport(file: string, { local, module, name }: ExportInfo, visited: Set<string>) {
  if (!module) return { resolved: file, importName: name };

  const importName = local ?? name;
  if (importName === '*') return null;
  if (!isRelativeImport(module)) return { resolved: module, importName, external: true };

  const target = resolveModuleFile(path.dirname(file), module);
  return target ? (followExport(target, importName, visited) ?? null) : null;
}

/** Follows an export to the module that defines it. `undefined`: `file` does not export the name. */
function followExport(file: string, exportName: string, visited: Set<string>): ResolveResult | null | undefined {
  const key = `${file}\0${exportName}`;
  if (visited.has(key)) return undefined;
  visited.add(key);

  const exports = parseExportsFromFile(file);
  const named = exports.find((ex) => ex.name === exportName);
  if (named) return followNamedExport(file, named, visited);

  // `export *` leaves the default export out
  const wildcards = exportName === 'default' ? [] : exports.filter((ex) => ex.name === '*');
  for (const { module } of wildcards) {
    const target = module ? resolveModuleFile(path.dirname(file), module) : null;
    const result = target ? followExport(target, exportName, visited) : undefined;
    if (result !== undefined) return result;
  }

  return undefined;
}

export function resolveExportThroughBarrel(
  barrelDir: string,
  exportName: string,
  exportMap: Map<string, string>,
  barrelFiles: string[] = ['index.ts', 'index.tsx', 'index.js', 'index.jsx']
): ResolveResult | null {
  for (const barrelFile of barrelFiles) {
    const file = path.join(barrelDir, barrelFile);
    const result = fs.existsSync(file) ? followExport(file, exportName, new Set()) : undefined;
    if (result !== undefined) return result;
  }

  // No barrel exports it: take the module under the barrel's directory that does
  const candidate = exportName === 'default' ? undefined : exportMap.get(exportName);
  if (candidate?.startsWith(path.resolve(barrelDir))) return { resolved: candidate, importName: exportName };

  return null;
}
