/** Another program can hold the clipboard, and then a write is lost without an error. */
export async function putOnClipboard(
  cb: { readText(): string; writeText(text: string): void },
  text: string,
  wait: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<boolean> {
  // What Windows may change on the way is not a lost text.
  const plain = (s: string): string => s.replace(/[\r\0]/g, '').replace(/[\ud800-\udfff]/g, '?').replace(/\ufffd/g, '?')
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await wait(60)
    cb.writeText(text)
    if (plain(cb.readText()) === plain(text)) return true
  }
  return false
}
