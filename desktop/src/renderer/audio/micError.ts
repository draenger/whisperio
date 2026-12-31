/** Turns a getUserMedia failure into something the user can act on. */
export function micErrorMessage(err: unknown): string {
  switch ((err as { name?: string } | null)?.name) {
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone found. Connect one and try again.'
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Whisperio is not allowed to use the microphone. Allow it in your system privacy settings.'
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone did not start. Another app may be using it.'
    default:
      return err instanceof Error ? err.message : String(err)
  }
}
