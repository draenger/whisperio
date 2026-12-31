/**
 * The error for an HTTP failure. The provider's own text stays out of it (it can quote the key or the
 * dictation); the one thing worth knowing from it is that the account is empty.
 */
export function apiError(provider: string, status: number, body: string): Error {
  const empty = /insufficient_quota|quota_exceeded|exceeded your current quota/.test(body)
  return new Error(`${provider} API error ${status}${empty ? ': insufficient_quota' : ''}`)
}
