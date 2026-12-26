/**
 * Types for what the scripts take from Bun and the workerd package, so the root typecheck reads them without
 * `@types/bun`. Only the calls `bundle-size.ts` and `workerd-check.ts` make.
 */
declare const Bun: {
  resolveSync(id: string, parent: string): string
  build(options: { entrypoints: Array<string>; target: "browser"; format: "esm"; minify: boolean }): Promise<{
    readonly success: boolean
    readonly logs: ReadonlyArray<unknown>
    readonly outputs: ReadonlyArray<Blob>
  }>
  spawn(command: Array<string>, options: { stdout: "inherit"; stderr: "inherit" }): { kill(): void }
  sleep(ms: number): Promise<void>
}

interface ImportMeta {
  /** Bun: the directory of the running file. */
  readonly dir: string
}

/** The workerd binary's path. */
declare module "workerd" {
  const binPath: string
  export default binPath
}
