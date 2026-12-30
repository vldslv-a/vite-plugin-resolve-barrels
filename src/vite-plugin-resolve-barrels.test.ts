/* eslint-disable sonarjs/no-duplicate-string */

import fs from 'fs';
import { SourceMap } from 'module';
import os from 'os';
import path from 'path';
import { resolveBarrelsPlugin } from './index.js';
import type { SourceMapPayload } from 'module';

global.console.log = jest.fn();

let tmpDir: string;
let origCwd: string;

// Helper function to call plugin methods without context issues
function callPluginMethod(plugin: ReturnType<typeof resolveBarrelsPlugin>, method: 'buildEnd' | 'buildStart'): void;
function callPluginMethod(
  plugin: ReturnType<typeof resolveBarrelsPlugin>,
  method: 'transform',
  code: string,
  id: string
): ReturnType<typeof plugin.transform>;
function callPluginMethod(plugin: ReturnType<typeof resolveBarrelsPlugin>, method: string, ...args: unknown[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
  return (plugin[method as keyof typeof plugin] as any)(...args);
}

/** Writes `files` under src/, then runs the plugin on `code` as src/consumer/<consumer>. */
function transformWith({
  code,
  consumer = 'file.tsx',
  files,
  options,
}: {
  code: string;
  consumer?: string;
  files: Record<string, string>;
  options?: Partial<Parameters<typeof resolveBarrelsPlugin>[0]>;
}) {
  for (const [name, source] of Object.entries(files)) {
    const file = path.join(tmpDir, 'src', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], ...options });
  callPluginMethod(plugin, 'buildStart');
  return callPluginMethod(plugin, 'transform', code, path.join(tmpDir, 'src', 'consumer', consumer));
}

beforeEach(() => {
  origCwd = process.cwd();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-barrels-'));
  fs.mkdirSync(path.join(tmpDir, 'src', 'widgets'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'src', 'consumer'), { recursive: true });
});

afterEach(() => {
  try {
    process.chdir(origCwd);
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

test('resolves named import from barrel to file', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const Component = 42;\n');

  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Component } from './foo';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Component } from 'widgets';\nconsole.log(Component);\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);

  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

  expect(res).not.toBeNull();

  expect(res!.code).toContain("import { Component } from '");
  expect(res!.code).toContain('widgets/foo');

  callPluginMethod(plugin, 'buildEnd');
});

test('keeps original import when symbol not found', () => {
  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, '// empty barrel\n');

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Bar } from 'widgets';\nconsole.log(Bar);\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

  // plugin returns a transform even when it doesn't change the import (it replaces with original)
  expect(res).not.toBeNull();
  expect(res!.code).toBe(originalCode);

  callPluginMethod(plugin, 'buildEnd');
});

test('resolves destructured and declared exports via exportMap fallback', () => {
  // create a file with destructured and object exports plus function/class/interface/enum
  const srcDir = path.join(tmpDir, 'src', 'widgets');
  const implPath = path.join(srcDir, 'many.ts');
  const implCode = [
    'export const [A, B] = [1, 2];',
    'export const { C, D } = { C: 3, D: 4 };',
    'export function Fn() {}',
    'export class Cls {}',
    'export interface IVal { a: number }',
    'export enum E { X = 1 }',
  ].join('\n');
  fs.writeFileSync(implPath, `${implCode}\n`);

  // empty index so transform still considers this a barrel
  const indexPath = path.join(srcDir, 'index.ts');
  fs.writeFileSync(indexPath, '// barrel\n');

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'many-consumer.ts');
  const originalCode = "import { A, C, Fn, Cls, IVal, E } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};
  expect(code).toContain("import { A } from '");
  expect(code).toContain("import { C } from '");
  expect(code).toContain("import { Fn } from '");
  expect(code).toContain("import { Cls } from '");
  expect(code).toContain("import { IVal } from '");
  expect(code).toContain("import { E } from '");

  callPluginMethod(plugin, 'buildEnd');
});

test('follows re-export alias and export * and external re-export', () => {
  const srcDir = path.join(tmpDir, 'src', 'widgets');
  // sub files
  const subA = path.join(srcDir, 'subA.ts');
  fs.writeFileSync(subA, 'export const Real = 42;\n');

  const subB = path.join(srcDir, 'subB.ts');
  fs.writeFileSync(subB, 'export const Star = 100;\n');

  // index re-exports: alias, star, and external
  const indexPath = path.join(srcDir, 'index.ts');
  const idxCode = [
    "export { Real as Alias } from './subA';",
    "export * from './subB';",
    "export { External as Ext } from 'external-pkg';",
  ].join('\n');
  fs.writeFileSync(indexPath, `${idxCode}\n`);

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'reexport-consumer.ts');
  const originalCode = "import { Alias, Star, Ext } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};

  // Alias should import Real as Alias from subA
  expect(code).toMatch(/import \{ Real as Alias \} from '.*subA'/);
  // Star should import from subB
  expect(code).toMatch(/import \{ Star \} from '.*subB'/);
  // Ext should import from external package specifier
  expect(code).toMatch(/import \{ External as Ext \} from 'external-pkg'/);

  callPluginMethod(plugin, 'buildEnd');
});

test('resolves through nested barrel indexes (parent re-exports)', () => {
  const srcDir = path.join(tmpDir, 'src', 'widgets');
  // nested structure: widgets/level1/index.ts -> './level2'
  const level2Dir = path.join(srcDir, 'level2');
  const leafPath = path.join(level2Dir, 'leaf.ts');
  fs.mkdirSync(level2Dir, { recursive: true });
  fs.writeFileSync(leafPath, 'export const Leaf = 9;\n');

  const level2Index = path.join(level2Dir, 'index.ts');
  fs.writeFileSync(level2Index, "export { Leaf } from './leaf';\n");

  const level1Index = path.join(srcDir, 'index.ts');
  fs.writeFileSync(level1Index, "export { Leaf } from './level2';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'nested-consumer.ts');
  const originalCode = "import { Leaf } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};
  expect(code).toMatch(/import \{ Leaf \} from '.*leaf'/);

  callPluginMethod(plugin, 'buildEnd');
});

test('writes logs to file when logToFile enabled', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const Widget = 123;\n');
  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Widget } from './foo';\n");
  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Widget } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const logFile = path.join(tmpDir, 'resolve.log');
  const plugin = resolveBarrelsPlugin({
    directories: ['widgets'],
    enable: true,
    logReplacements: true,
    logToFile: true,
    logFilePath: logFile,
  });
  callPluginMethod(plugin, 'buildStart');
  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  callPluginMethod(plugin, 'buildEnd');
  const txt = fs.readFileSync(logFile, 'utf8');
  expect(txt).toContain('[resolve-barrels]');
  expect(txt).toContain('transform:');
});

test('disabled plugin returns null and non-ts files are skipped', () => {
  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: false });
  callPluginMethod(plugin, 'buildStart');
  const res = callPluginMethod(
    plugin,
    'transform',
    "import { X } from 'widgets'",
    path.join(tmpDir, 'src', 'consumer', 'a.css')
  );
  expect(res).toBeNull();
  callPluginMethod(plugin, 'buildEnd');
});

test('internal behavior covered via plugin: module and re-exports', () => {
  const srcDir = path.join(tmpDir, 'src', 'widgets');
  fs.mkdirSync(srcDir, { recursive: true });

  // a.ts exports A
  const aPath = path.join(srcDir, 'a.ts');
  fs.writeFileSync(aPath, 'export const A = 1;\n');

  // re.ts re-exports A as Y and export *
  const rePath = path.join(srcDir, 're.ts');
  fs.writeFileSync(rePath, "export { A as Y } from './a';\nexport * from './a';\n");

  // index exports from re (simulate barrel)
  const indexPath = path.join(srcDir, 'index.ts');
  fs.writeFileSync(indexPath, "export { Y } from './re';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'int-consumer.ts');
  const originalCode = "import { A, Y } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');
  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};
  // should resolve to the file that defines A
  expect(code).toContain('a');
  expect(code).toContain('import');
  callPluginMethod(plugin, 'buildEnd');
});

test('buildStart handles writeFileSync errors gracefully', () => {
  process.chdir(tmpDir);
  const orig = fs.writeFileSync;
  try {
    fs.writeFileSync = () => {
      throw new Error('nope');
    };
    const plugin = resolveBarrelsPlugin({
      directories: ['widgets'],
      enable: true,
      logToFile: true,
      logFilePath: 'some/path',
    });
    expect(() => {
      callPluginMethod(plugin, 'buildStart');
      callPluginMethod(plugin, 'buildEnd');
    }).not.toThrow();
  } finally {
    fs.writeFileSync = orig;
  }
});

test('array/object binding with propertyName in export is parsed and resolved', () => {
  const srcDir = path.join(tmpDir, 'src', 'widgets');
  fs.mkdirSync(srcDir, { recursive: true });

  // Create a file that uses array/object binding with property names
  const complex = path.join(srcDir, 'complex.ts');
  const complexCode = ['export const [{ x: Foo }, B] = [{ x: 1 }, 2];', 'export const { C: CLocal } = { C: 3 };'].join(
    '\n'
  );
  fs.writeFileSync(complex, `${complexCode}\n`);

  // barrel index exporting Foo and CLocal
  fs.writeFileSync(path.join(srcDir, 'index.ts'), "export { Foo, CLocal } from './complex';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'complex-consumer.ts');
  const originalCode = "import { Foo, CLocal } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');
  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};
  expect(code).toContain('complex');
  expect(code).toContain('import');
  callPluginMethod(plugin, 'buildEnd');
});

test('resolveExportThroughBarrel follows candidateDir when module spec is directory', () => {
  const srcDir = path.join(tmpDir, 'src', 'widgets');
  const subdir = path.join(srcDir, 'subdir');
  fs.mkdirSync(subdir, { recursive: true });

  // leaf file inside subdir
  const leaf = path.join(subdir, 'leaf.ts');
  fs.writeFileSync(leaf, 'export const Deep = 5;\n');

  // subdir/index.ts exporting Deep
  fs.writeFileSync(path.join(subdir, 'index.ts'), "export { Deep } from './leaf';\n");

  // root index re-exports from './subdir'
  fs.writeFileSync(path.join(srcDir, 'index.ts'), "export { Deep } from './subdir';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'deep-consumer.ts');
  const originalCode = "import { Deep } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');
  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};
  expect(code).toMatch(/import \{ Deep \} from '.*leaf'/);
  callPluginMethod(plugin, 'buildEnd');
});

test('resolves aliased imports with @ alias', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const Component = 42;\n');

  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Component } from './foo';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Component } from '@/widgets';\nconsole.log(Component);\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);

  const plugin = resolveBarrelsPlugin({
    directories: ['widgets'],
    enable: true,
    alias: { '@': 'src' },
  });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

  expect(res).not.toBeNull();
  expect(res!.code).toContain("import { Component } from '");
  expect(res!.code).toContain('widgets/foo');

  callPluginMethod(plugin, 'buildEnd');
});

test('resolves aliased imports with custom alias prefix', () => {
  const barPath = path.join(tmpDir, 'src', 'widgets', 'bar.ts');
  fs.writeFileSync(barPath, 'export const Widget = 99;\n');

  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Widget } from './bar';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Widget } from '@widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);

  const plugin = resolveBarrelsPlugin({
    directories: ['widgets'],
    enable: true,
    alias: { '@widgets': 'src/widgets' },
  });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

  expect(res).not.toBeNull();
  expect(res!.code).toContain("import { Widget } from '");
  expect(res!.code).toContain('widgets/bar');

  callPluginMethod(plugin, 'buildEnd');
});

test('handles multiple aliases correctly', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const A = 1;\n');

  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { A } from './foo';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { A } from '@/widgets';\nimport { B } from '~/widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);

  const plugin = resolveBarrelsPlugin({
    directories: ['widgets'],
    enable: true,
    alias: { '@': 'src', '~': 'src' },
  });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

  expect(res).not.toBeNull();
  expect(res!.code).toContain("import { A } from '");
  expect(res!.code).toContain('widgets/foo');

  callPluginMethod(plugin, 'buildEnd');
});

test('non-aliased imports still work when aliases are configured', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const Component = 42;\n');

  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Component } from './foo';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Component } from 'widgets';\nconsole.log(Component);\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);

  const plugin = resolveBarrelsPlugin({
    directories: ['widgets'],
    enable: true,
    alias: { '@': 'src' },
  });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

  expect(res).not.toBeNull();
  expect(res!.code).toContain("import { Component } from '");
  expect(res!.code).toContain('widgets/foo');

  callPluginMethod(plugin, 'buildEnd');
});

test('alias resolution matches longest prefix first', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const Component = 42;\n');

  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Component } from './foo';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Component } from '@app/widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);

  const plugin = resolveBarrelsPlugin({
    directories: ['widgets'],
    enable: true,
    alias: {
      '@': 'other/path',
      '@app': 'src',
    },
  });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

  expect(res).not.toBeNull();
  expect(res!.code).toContain("import { Component } from '");
  expect(res!.code).toContain('widgets/foo');

  callPluginMethod(plugin, 'buildEnd');
});

test('external re-export with same name imports from package specifier', () => {
  const srcDir = path.join(tmpDir, 'src', 'widgets');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'index.ts'), "export { External } from 'external-pkg';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'ext-consumer.ts');
  const originalCode = "import { External } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');
  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};
  expect(code).toContain("import { External } from 'external-pkg'");
  callPluginMethod(plugin, 'buildEnd');
});

test('logs to console when logReplacements is enabled', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const Element = 999;\n');
  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Element } from './foo';\n");
  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Element } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {
    // intentionally empty
  });
  const plugin = resolveBarrelsPlugin({
    directories: ['widgets'],
    enable: true,
    logReplacements: true,
  });
  callPluginMethod(plugin, 'buildStart');
  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  callPluginMethod(plugin, 'buildEnd');

  expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('[resolve-barrels]'));
  consoleSpy.mockRestore();
});

test('skips transformation when barrel index does not exist', () => {
  // Create a consumer file that imports from a directory without index.ts
  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { NonExistent } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

  // Should return null because no barrel index exists
  expect(res).toBeNull();

  callPluginMethod(plugin, 'buildEnd');
});

test('skips transformation for default and namespace imports', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const Module = 777;\nexport default 42;\n');
  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Module } from './foo';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode1 = "import widgets from 'widgets';\n"; // default import
  const originalCode2 = "import * as widgets from 'widgets';\n"; // namespace import
  fs.writeFileSync(consumerPath, originalCode1);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');

  // Test default import
  const res1 = callPluginMethod(plugin, 'transform', originalCode1, consumerPath);
  expect(res1).toBeNull();

  // Test namespace import
  const res2 = callPluginMethod(plugin, 'transform', originalCode2, consumerPath);
  expect(res2).toBeNull();

  callPluginMethod(plugin, 'buildEnd');
});

test('handles import aliases (as keyword) correctly', () => {
  const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
  fs.writeFileSync(fooPath, 'export const Original = 1;\n');
  const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
  fs.writeFileSync(indexPath, "export { Original } from './foo';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
  const originalCode = "import { Original as Renamed } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');

  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};

  // Should preserve the alias in the direct import
  expect(code).toMatch(/import \{ Original as Renamed \} from '.*foo'/);

  callPluginMethod(plugin, 'buildEnd');
});

test('handles external import aliases correctly', () => {
  const srcDir = path.join(tmpDir, 'src', 'widgets');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'index.ts'), "export { ExternalItem as LocalAlias } from 'external-pkg';\n");

  const consumerPath = path.join(tmpDir, 'src', 'consumer', 'ext-alias-consumer.ts');
  const originalCode = "import { LocalAlias as MyName } from 'widgets';\n";
  fs.writeFileSync(consumerPath, originalCode);

  process.chdir(tmpDir);
  const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
  callPluginMethod(plugin, 'buildStart');
  const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);
  expect(res).not.toBeNull();
  const { code } = res ?? {};

  // Should import from external package with correct aliasing
  expect(code).toContain("import { ExternalItem as MyName } from 'external-pkg'");
  callPluginMethod(plugin, 'buildEnd');
});

describe('Non-index.ts barrel files', () => {
  test('resolves from api.ts barrel file', () => {
    const srcDir = path.join(tmpDir, 'src', 'api');
    fs.mkdirSync(srcDir, { recursive: true });

    // Create api.ts barrel file
    const apiBarrel = path.join(srcDir, 'api.ts');
    fs.writeFileSync(apiBarrel, "export { UserService } from './services';\n");

    // Create the actual service file
    const servicePath = path.join(srcDir, 'services.ts');
    fs.writeFileSync(servicePath, 'export const UserService = { name: "user" };\n');

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'api-consumer.ts');
    const originalCode = "import { UserService } from 'api';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({
      directories: ['api'],
      barrelFiles: ['api.ts', 'index.ts'],
      enable: true,
    });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toContain('services');
    expect(res!.code).toContain('UserService');
    callPluginMethod(plugin, 'buildEnd');
  });

  test('resolves from models.ts barrel file', () => {
    const srcDir = path.join(tmpDir, 'src', 'api');
    fs.mkdirSync(srcDir, { recursive: true });

    const modelsBarrel = path.join(srcDir, 'models.ts');
    fs.writeFileSync(modelsBarrel, "export { User } from './types';\n");

    const typesPath = path.join(srcDir, 'types.ts');
    fs.writeFileSync(typesPath, 'export interface User { id: number; }\n');

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'models-consumer.ts');
    const originalCode = "import { User } from 'api';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({
      directories: ['api'],
      barrelFiles: ['models.ts', 'api.ts', 'index.ts'],
      enable: true,
    });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toContain('types');
    callPluginMethod(plugin, 'buildEnd');
  });

  test('tries barrel files in order until finds match', () => {
    const srcDir = path.join(tmpDir, 'src', 'data');
    fs.mkdirSync(srcDir, { recursive: true });

    // Only create api.ts, not index.ts
    const apiBarrel = path.join(srcDir, 'api.ts');
    fs.writeFileSync(apiBarrel, "export { getData } from './fetcher';\n");

    const fetcherPath = path.join(srcDir, 'fetcher.ts');
    fs.writeFileSync(fetcherPath, 'export const getData = () => {};\n');

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'data-consumer.ts');
    const originalCode = "import { getData } from 'data';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({
      directories: ['data'],
      barrelFiles: ['index.ts', 'api.ts', 'models.ts'], // index.ts doesn't exist
      enable: true,
    });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toContain('fetcher');
    callPluginMethod(plugin, 'buildEnd');
  });
});

describe('preserveExtensions option', () => {
  test('strips extensions by default', () => {
    const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
    fs.writeFileSync(fooPath, 'export const Component = 42;\n');

    const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
    fs.writeFileSync(indexPath, "export { Component } from './foo';\n");

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
    const originalCode = "import { Component } from 'widgets';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toContain('widgets/foo');
    expect(res!.code).not.toContain('.ts');
    callPluginMethod(plugin, 'buildEnd');
  });

  test('preserves extensions when preserveExtensions is true', () => {
    const fooPath = path.join(tmpDir, 'src', 'widgets', 'foo.ts');
    fs.writeFileSync(fooPath, 'export const Component = 42;\n');

    const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
    fs.writeFileSync(indexPath, "export { Component } from './foo';\n");

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
    const originalCode = "import { Component } from 'widgets';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({
      directories: ['widgets'],
      preserveExtensions: true,
      enable: true,
    });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toContain('widgets/foo.ts');
    callPluginMethod(plugin, 'buildEnd');
  });
});

describe('Non-src rootDir', () => {
  test('resolves from lib directory as rootDir', () => {
    // Create lib directory instead of src
    const libDir = path.join(tmpDir, 'lib', 'widgets');
    fs.mkdirSync(libDir, { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'lib', 'consumer'), { recursive: true });

    const fooPath = path.join(libDir, 'foo.ts');
    fs.writeFileSync(fooPath, 'export const Component = 42;\n');

    const indexPath = path.join(libDir, 'index.ts');
    fs.writeFileSync(indexPath, "export { Component } from './foo';\n");

    const consumerPath = path.join(tmpDir, 'lib', 'consumer', 'file.ts');
    const originalCode = "import { Component } from 'widgets';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({
      directories: ['widgets'],
      rootDir: 'lib',
      enable: true,
    });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toContain('Component');
    expect(res!.code).toContain('foo');
    callPluginMethod(plugin, 'buildEnd');
  });

  test('handles multiple rootDirs', () => {
    // Create widgets in lib/
    const libDir = path.join(tmpDir, 'lib', 'widgets');
    fs.mkdirSync(libDir, { recursive: true });

    const libComponent = path.join(libDir, 'lib-component.ts');
    fs.writeFileSync(libComponent, 'export const LibComponent = 1;\n');

    const libIndex = path.join(libDir, 'index.ts');
    fs.writeFileSync(libIndex, "export { LibComponent } from './lib-component';\n");

    // Create features in src/
    const srcDir = path.join(tmpDir, 'src', 'features');
    fs.mkdirSync(srcDir, { recursive: true });

    const srcComponent = path.join(srcDir, 'src-component.ts');
    fs.writeFileSync(srcComponent, 'export const SrcComponent = 2;\n');

    const srcIndex = path.join(srcDir, 'index.ts');
    fs.writeFileSync(srcIndex, "export { SrcComponent } from './src-component';\n");

    // Consumer in src/
    fs.mkdirSync(path.join(tmpDir, 'src', 'consumer'), { recursive: true });
    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
    const originalCode = ["import { LibComponent } from 'widgets';", "import { SrcComponent } from 'features';"].join(
      '\n'
    );
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({
      directories: ['widgets', 'features'],
      rootDir: ['lib', 'src'], // Multiple roots
      enable: true,
    });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toContain('LibComponent');
    expect(res!.code).toContain('lib-component');
    expect(res!.code).toContain('SrcComponent');
    expect(res!.code).toContain('src-component');
    callPluginMethod(plugin, 'buildEnd');
  });
});

describe('Enhanced alias resolution with custom rootDirs', () => {
  test('resolves alias pointing to non-src directory', () => {
    const libDir = path.join(tmpDir, 'lib', 'widgets');
    fs.mkdirSync(libDir, { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src', 'consumer'), { recursive: true });

    const component = path.join(libDir, 'component.ts');
    fs.writeFileSync(component, 'export const Widget = 1;\n');

    const indexPath = path.join(libDir, 'index.ts');
    fs.writeFileSync(indexPath, "export { Widget } from './component';\n");

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
    const originalCode = "import { Widget } from '@lib/widgets';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({
      directories: ['widgets'],
      rootDir: 'lib',
      alias: { '@lib': 'lib' },
      enable: true,
    });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toContain('Widget');
    expect(res!.code).toContain('component');
    callPluginMethod(plugin, 'buildEnd');
  });
});

describe('Mixed resolved and unresolved imports (v0.2.0 bug fix)', () => {
  test('does not duplicate identifiers when some imports are resolved and some are not', () => {
    const srcDir = path.join(tmpDir, 'src', 'widgets');

    // Create a file with one export that will be resolved
    const resolvedPath = path.join(srcDir, 'resolved.ts');
    fs.writeFileSync(resolvedPath, 'export const ResolvedSymbol = 42;\n');

    // Create index that only re-exports ResolvedSymbol
    const indexPath = path.join(srcDir, 'index.ts');
    fs.writeFileSync(indexPath, "export { ResolvedSymbol } from './resolved';\n");

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'file.ts');
    // Import both ResolvedSymbol (can be resolved) and UnresolvedSymbol (cannot be resolved)
    const originalCode =
      "import { ResolvedSymbol, UnresolvedSymbol } from 'widgets';\nconsole.log(ResolvedSymbol, UnresolvedSymbol);\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);

    const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
    callPluginMethod(plugin, 'buildStart');

    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    const { code } = res!;

    // Should have direct import for ResolvedSymbol
    expect(code).toMatch(/import \{ ResolvedSymbol \} from '.*resolved'/);

    // Should have fallback import ONLY for UnresolvedSymbol (not the original with both)
    expect(code).toMatch(/import \{ UnresolvedSymbol \} from 'widgets'/);

    // CRITICAL: ResolvedSymbol should appear only ONCE in imports (not duplicated)
    const resolvedSymbolMatches = code.match(/import.*ResolvedSymbol/g);
    expect(resolvedSymbolMatches).toHaveLength(1);

    callPluginMethod(plugin, 'buildEnd');
  });
});

describe('Default export support', () => {
  test('resolves barrel re-export of default function to default import', () => {
    const componentPath = path.join(tmpDir, 'src', 'widgets', 'SearchFilters.tsx');
    fs.writeFileSync(componentPath, 'export default function SearchFilters() { return null; }\n');

    const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
    fs.writeFileSync(indexPath, "export { default as SearchFilters } from './SearchFilters';\n");

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'page.tsx');
    const originalCode = "import { SearchFilters } from 'widgets';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toMatch(/import SearchFilters from '.*SearchFilters'/);
    expect(res!.code).not.toContain('import {');
    callPluginMethod(plugin, 'buildEnd');
  });

  test('resolves barrel re-export of default class to default import', () => {
    const componentPath = path.join(tmpDir, 'src', 'widgets', 'MyClass.ts');
    fs.writeFileSync(componentPath, 'export default class MyClass {}\n');

    const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
    fs.writeFileSync(indexPath, "export { default as MyClass } from './MyClass';\n");

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'consumer.ts');
    const originalCode = "import { MyClass } from 'widgets';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toMatch(/import MyClass from '.*MyClass'/);
    expect(res!.code).not.toContain('import {');
    callPluginMethod(plugin, 'buildEnd');
  });

  test('resolves barrel re-export of default assignment to default import', () => {
    const componentPath = path.join(tmpDir, 'src', 'widgets', 'utils.ts');
    fs.writeFileSync(componentPath, 'const helper = () => {};\nexport default helper;\n');

    const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
    fs.writeFileSync(indexPath, "export { default as helper } from './utils';\n");

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'consumer.ts');
    const originalCode = "import { helper } from 'widgets';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toMatch(/import helper from '.*utils'/);
    expect(res!.code).not.toContain('import {');
    callPluginMethod(plugin, 'buildEnd');
  });

  test('resolves default re-export with local alias in user import', () => {
    const componentPath = path.join(tmpDir, 'src', 'widgets', 'Button.tsx');
    fs.writeFileSync(componentPath, 'export default function Button() { return null; }\n');

    const indexPath = path.join(tmpDir, 'src', 'widgets', 'index.ts');
    fs.writeFileSync(indexPath, "export { default as Button } from './Button';\n");

    const consumerPath = path.join(tmpDir, 'src', 'consumer', 'page.tsx');
    const originalCode = "import { Button as Btn } from 'widgets';\n";
    fs.writeFileSync(consumerPath, originalCode);

    process.chdir(tmpDir);
    const plugin = resolveBarrelsPlugin({ directories: ['widgets'], enable: true });
    callPluginMethod(plugin, 'buildStart');
    const res = callPluginMethod(plugin, 'transform', originalCode, consumerPath);

    expect(res).not.toBeNull();
    expect(res!.code).toMatch(/import Btn from '.*Button'/);
    callPluginMethod(plugin, 'buildEnd');
  });
});

describe('Parsing without the TypeScript compiler', () => {
  test('works when the installed typescript has no compiler API, as TypeScript 7', async () => {
    fs.writeFileSync(path.join(tmpDir, 'src', 'widgets', 'foo.ts'), 'export const Component = 42;\n');
    fs.writeFileSync(path.join(tmpDir, 'src', 'widgets', 'index.ts'), "export { Component } from './foo';\n");
    process.chdir(tmpDir);

    await jest.isolateModulesAsync(async () => {
      jest.doMock('typescript', () => ({ version: '7.0.2' }));
      const isolated = await import('./index.js');
      const plugin = isolated.resolveBarrelsPlugin({ directories: ['widgets'] });
      callPluginMethod(plugin, 'buildStart');
      const res = callPluginMethod(
        plugin,
        'transform',
        "import { Component } from 'widgets';\n",
        path.join(tmpDir, 'src', 'consumer', 'file.ts')
      );

      expect(res!.code).toBe("import { Component } from '../widgets/foo';\n");
    });
    jest.dontMock('typescript');
  });

  test.each([
    ['ts', 'const a = <number>value;\nconst b = value satisfies number;'],
    ['ts', 'enum E { A }\nabstract class C<T> { constructor(private readonly x: T) {} }\ndeclare const d: E;'],
    ['ts', 'function f(a: string): void;\nfunction f(a: unknown) {}\n@dec() class D { @dec x = 1; }'],
    ['tsx', 'const f = <T,>(a: T) => <div {...a}>{a as string}</div>;'],
    ['jsx', 'const f = (a) => <>{a}</>;'],
    ['js', 'const f = (a) => <div>{a}</div>;'],
  ])('reads the syntax of .%s: %s', (extension, rest) => {
    const res = transformWith({
      code: `import { Component } from 'widgets';\n${rest}\n`,
      consumer: `file.${extension}`,
      files: {
        'widgets/foo.ts': 'export const Component = 42;',
        'widgets/index.ts': "export { Component } from './foo';",
      },
    });

    expect(res!.code).toBe(`import { Component } from '../widgets/foo';\n${rest}\n`);
  });

  test('finds every kind of export', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'fn', 'asyncFn', 'over', 'Cls', 'Abs', 'Shape', 'Enum'];
    const res = transformWith({
      code: `import { ${names.join(', ')}, local as renamed } from 'widgets';\n`,
      files: {
        'widgets/index.ts': "export * from './all';",
        'widgets/all.ts': [
          'export const a = 1, b: number = 2;',
          'export const [c, , d = 1, ...e] = [1, 2, 3, 4];',
          'export const { f, x: g, y: h = 1, ...i } = { f: 1, x: 2 };',
          'export function fn() {}',
          'export async function asyncFn() {}',
          'export function over(x: string): void;',
          'export function over(x: unknown) {}',
          'export class Cls {}',
          'export abstract class Abs {}',
          'export interface Shape { a: number }',
          'export const enum Enum { A }',
          'const inner = 1;',
          'export { inner as local };',
        ].join('\n'),
      },
    });

    expect(res!.code).toBe(
      [
        ...names.map((name) => `import { ${name} } from '../widgets/all';`),
        "import { local as renamed } from '../widgets/all';\n",
      ].join('\n')
    );
  });

  test('keeps the exported name of an import written as a string', () => {
    const res = transformWith({
      code: "import { 'any name' as a, 'missing name' as b } from 'widgets';\n",
      files: {
        'widgets/foo.ts': "const a = 1;\nexport { a as 'any name' };",
        'widgets/index.ts': "export { 'any name' } from './foo';",
      },
    });

    expect(res!.code).toBe(
      `import { "any name" as a } from '../widgets/foo';\nimport { "missing name" as b } from 'widgets';\n`
    );
  });

  test('leaves a file it cannot parse to the bundler, which reports the syntax error', () => {
    const res = transformWith({
      code: "import { Component } from 'widgets';\nconst = ;\n",
      files: {
        'widgets/foo.ts': 'export const Component = 42;',
        'widgets/index.ts': "export { Component } from './foo';",
      },
    });

    expect(res).toBeNull();
  });

  test('ignores text in strings and comments that looks like an import', () => {
    const res = transformWith({
      code: [
        `const a = "import { Component } from 'widgets';";`,
        "const b = `import { Component } from 'widgets';`;",
        "// import { Component } from 'widgets';",
        "/* import { Component } from 'widgets'; */",
      ].join('\n'),
      files: {
        'widgets/foo.ts': 'export const Component = 42;',
        'widgets/index.ts': "export { Component } from './foo';",
      },
    });

    expect(res).toBeNull();
  });
});

describe('Type-only imports', () => {
  const files = {
    'widgets/index.ts': "export type { Props } from './button';\nexport { Button, type Size } from './button';",
    'widgets/button.ts':
      'export interface Props {}\nexport type Size = 1;\nexport const Button = 1;\nexport default 2;',
  };

  test.each([
    "import type { Props } from 'widgets';",
    "import type { Props as ButtonProps, Size } from 'widgets';",
    "import { type Props } from 'widgets';",
    "import { type Props as ButtonProps, type Size } from 'widgets';",
    "import type Default from 'widgets';",
    "import type * as widgets from 'widgets';",
    "export type { Props } from 'widgets';",
    "export { type Props, Button } from 'widgets';",
    "export type * from 'widgets';",
  ])('leaves as it is: %s', (code) => {
    expect(transformWith({ code, files })).toBeNull();
  });

  test('keeps the kind of each specifier of a mixed import', () => {
    const res = transformWith({
      code: "import { type Props, Button, type Size as S, Missing, Button as B } from 'widgets';\n",
      files,
    });

    expect(res!.code).toBe(
      [
        "import { Button } from '../widgets/button';",
        "import { Button as B } from '../widgets/button';",
        "import type { Props, Size as S } from 'widgets';",
        "import { Missing } from 'widgets';\n",
      ].join('\n')
    );
  });

  test('keeps the kinds when no value of the import is resolved', () => {
    const res = transformWith({ code: "import { type Props, Missing } from 'widgets';\n", files });

    expect(res!.code).toBe("import type { Props } from 'widgets';\nimport { Missing } from 'widgets';\n");
  });

  test('imports a value named type as a value', () => {
    const res = transformWith({
      code: "import { type, type as kind } from 'widgets';\n",
      files: {
        'widgets/index.ts': "export { type } from './type';",
        'widgets/type.ts': 'const type = 1;\nexport { type };',
      },
    });

    expect(res!.code).toBe(
      "import { type } from '../widgets/type';\nimport { type as kind } from '../widgets/type';\n"
    );
  });
});

describe('Following re-exports', () => {
  test.each<{ title: string; code: string; files: Record<string, string>; expected: string }>([
    {
      title: 'a name changed by the outer barrel',
      code: "import { Outer } from 'widgets';",
      files: {
        'widgets/index.ts': "export { Inner as Outer } from './nested';",
        'widgets/nested/index.ts': "export { Inner } from './inner';",
        'widgets/nested/inner.ts': 'export const Inner = 1;',
        'widgets/nested/unrelated.ts': 'export const Outer = 2;',
      },
      expected: "import { Inner as Outer } from '../widgets/nested/inner';",
    },
    {
      title: 'a name changed in both barrels',
      code: "import { Outer as Mine } from 'widgets';",
      files: {
        'widgets/index.ts': "export { Middle as Outer } from './nested';",
        'widgets/nested/index.ts': "export { default as Middle } from './inner';",
        'widgets/nested/inner.ts': 'export default 1;',
      },
      expected: "import Mine from '../widgets/nested/inner';",
    },
    {
      title: 'a name two nested barrels export, by the one the outer barrel takes it from',
      code: "import { X } from 'widgets';",
      files: {
        'widgets/index.ts': "export { A } from './one';\nexport { X } from './two';",
        'widgets/one/index.ts': "export { A, X } from './x';",
        'widgets/one/x.ts': "export const A = 1;\nexport const X = 'one';",
        'widgets/two/index.ts': "export { X } from './x';",
        'widgets/two/x.ts': "export const X = 'two';",
      },
      expected: "import { X } from '../widgets/two/x';",
    },
    {
      title: 'export * through nested barrels',
      code: "import { X } from 'widgets';",
      files: {
        'widgets/index.ts': "export * from './empty';\nexport * from './nested';",
        'widgets/empty.ts': 'export {};',
        'widgets/nested/index.ts': "export * from './x';",
        'widgets/nested/x.ts': 'export const X = 1;',
      },
      expected: "import { X } from '../widgets/nested/x';",
    },
    {
      title: 'export * to a barrel that names the export',
      code: "import { X } from 'widgets';",
      files: {
        'widgets/index.ts': "export * from './nested';",
        'widgets/nested/index.ts': "export { X } from './x';",
        'widgets/nested/x.ts': 'export const X = 1;',
      },
      expected: "import { X } from '../widgets/nested/x';",
    },
    {
      title: 'barrels that re-export each other',
      code: "import { X } from 'widgets';",
      files: {
        'widgets/index.ts': "export * from './nested';\nexport * from './x';",
        'widgets/nested/index.ts': "export * from '..';",
        'widgets/x.ts': 'export const X = 1;',
      },
      expected: "import { X } from '../widgets/x';",
    },
    {
      title: 'a nested barrel that takes the export from a package',
      code: "import { X } from 'widgets';",
      files: {
        'widgets/index.ts': "export * from './nested';",
        'widgets/nested/index.ts': "export { Y as X } from 'package';",
      },
      expected: "import { Y as X } from 'package';",
    },
    {
      title: 'the own code of a barrel, imported from the barrel, beside its re-exports',
      code: "import { own, X } from 'widgets';",
      files: {
        'widgets/index.ts': "export const own = 1;\nexport { X } from './x';",
        'widgets/x.ts': 'export const X = 1;',
      },
      expected: "import { own } from '../widgets/index';\nimport { X } from '../widgets/x';",
    },
    {
      title: 'the own code of a nested barrel, not of a file named as its directory',
      code: "import { X } from 'widgets';",
      files: {
        'widgets/index.ts': "export { X } from './nested/index';",
        'widgets/nested/index.ts': 'export const X = 1;',
        'widgets/nested.ts': 'export const X = 2;',
      },
      expected: "import { X } from '../widgets/nested/index';",
    },
  ])('resolves $title', ({ code, expected, files }) => {
    expect(transformWith({ code, files })!.code).toBe(expected);
  });

  test.each<{ title: string; code: string; files: Record<string, string> }>([
    {
      title: 'a namespace re-export, whatever another module calls the same',
      code: "import { shapes } from 'widgets';",
      files: {
        'widgets/index.ts': "export * as shapes from './shapes';",
        'widgets/shapes.ts': 'export const circle = 1;',
        'widgets/unrelated.ts': 'export const shapes = 2;',
      },
    },
    {
      title: 'a default export behind export *, which leaves it out',
      code: "import { default as X } from 'widgets';",
      files: { 'widgets/index.ts': "export * from './x';", 'widgets/x.ts': 'export default 1;' },
    },
  ])('leaves on the barrel $title', ({ code, files }) => {
    expect(transformWith({ code, files })!.code).toBe(code);
  });
});

describe('Rewriting an import', () => {
  const files = {
    'widgets/index.ts': "export { X } from './x';",
    'widgets/x.ts': 'export const X = 1;',
  };

  test('keeps the default import beside the named ones', () => {
    const code = "import widgets, { X } from 'widgets';\n";

    expect(transformWith({ code, files })!.code).toBe(
      "import { X } from '../widgets/x';\nimport widgets from 'widgets';\n"
    );
  });

  test('keeps the default import beside a named one that stays on the barrel', () => {
    const code = "import widgets, { X, Missing } from 'widgets';\n";

    expect(transformWith({ code, files })!.code).toBe(
      "import { X } from '../widgets/x';\nimport widgets, { Missing } from 'widgets';\n"
    );
  });

  test('rewrites an import once when two directories match it', () => {
    const res = transformWith({
      code: "import { X } from 'widgets/nested';\nconsole.log(X);\n",
      files: { 'widgets/nested/index.ts': "export { X } from './x';", 'widgets/nested/x.ts': 'export const X = 1;' },
      options: { directories: ['widgets', 'widgets/nested'] },
    });

    expect(res!.code).toBe("import { X } from '../widgets/nested/x';\nconsole.log(X);\n");
  });

  test('maps the code after a rewritten import to where it was', () => {
    const code = "import {\n  X,\n  Missing,\n} from 'widgets';\n\nthrow new Error(X + Missing);\n";
    const res = transformWith({ code, files })!;

    const line = res.code.split('\n').findIndex((text) => text.startsWith('throw'));
    const map = JSON.parse(JSON.stringify(res.map)) as SourceMapPayload;

    expect(line).not.toBe(5);
    expect(new SourceMap(map).findEntry(line, 0)).toMatchObject({ originalColumn: 0, originalLine: 5 });
  });
});
