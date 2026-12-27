declare module 'gltf-validator' {
  export interface Issue {
    code: string
    message: string
    /** 0 is an error, 1 a warning. */
    severity: number
    pointer: string
  }
  export function validateBytes(
    file: Uint8Array,
    options?: {
      ignoredIssues?: string[]
      externalResourceFunction?: (uri: string) => Promise<Uint8Array>
    },
  ): Promise<{ issues: { messages: Issue[] } }>
}
