import { describe, expect, it } from 'vite-plus/test';
import { declExportNames } from './decl-exports.ts';

describe('declExportNames', () => {
  it('reads inline declarations', () => {
    const names = declExportNames(
      'export declare function make(): void;\nexport interface Opts {}\n',
    );
    expect([...names].sort()).toEqual(['Opts', 'make']);
  });

  it('reads a const enum by its name, and every name of one statement', () => {
    const names = declExportNames(
      'export declare const enum Status { Ok }\nexport declare const A: 1, B: 2;\n',
    );
    expect([...names].sort()).toEqual(['A', 'B', 'Status']);
  });

  it('adds default for export default', () => {
    expect(declExportNames('export default make;\n').has('default')).toBe(true);
  });

  it('does not add default without an export default', () => {
    expect(declExportNames('export { make };\n').has('default')).toBe(false);
  });

  it('names an aliased export by its exported name, not the local one', () => {
    const names = declExportNames('export { Err as A, ok };\n');
    expect(names.has('A')).toBe(true);
    expect(names.has('ok')).toBe(true);
    expect(names.has('Err')).toBe(false);
  });

  it('drops the type modifier in an export list', () => {
    expect(declExportNames('export { type Platform };\n').has('Platform')).toBe(
      true,
    );
  });
});
