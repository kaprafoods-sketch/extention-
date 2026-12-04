/** The one Node API the tests use, typed here so the project needs no @types/node. */
declare module "node:fs" {
  export function readFileSync(path: string): Uint8Array;
}
