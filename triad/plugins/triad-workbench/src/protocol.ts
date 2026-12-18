export {}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'triad.summary': {
      input: Record<string, never>
      output: { tier: string; checkedAt: string }
    }
  }
}
