// Never launch an external compiler from a worker that may receive SIGKILL.
export const typescriptArgs = process.allowedNodeEnvironmentFlags.has('--experimental-transform-types')
  ? ['--experimental-transform-types', '--loader', new URL('./typescript-loader.mjs', import.meta.url).href]
  : ['--import', new URL('./register-typescript.mjs', import.meta.url).href];
