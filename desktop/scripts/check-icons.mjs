// Looks for the old purple icon inside finished files: an .exe keeps its icons as they are, and so does app.asar.
//   node scripts/check-icons.mjs <file or folder>...     each .exe also has to have all pictures of build/icon.ico
// A single installer holds the program itself compressed, so the folder it was made from, or an installed one, is needed too.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Every picture of the icon that was there until the teal one: its length, its first 24 bytes, its SHA-256 (the first half). */
const OLD = [
  [1128, '280000001000000020000000010020000000000000040000', 'ef67a7c215fdef0f47ac984fd701696e'],
  [2440, '280000001800000030000000010020000000000000090000', 'e493733533edbaebbf9f357c1d0052c4'],
  [4264, '280000002000000040000000010020000000000000100000', 'ed82a7e5508b923a6bec033482e0c948'],
  [9640, '280000003000000060000000010020000000000000240000', '964b26298350cf6b526774647962f180'],
  [16936, '280000004000000080000000010020000000000000400000', '8773b0f010967c4a3908d4cd56902f40'],
  [19396, '89504e470d0a1a0a0000000d494844520000010000000100', 'e23e419cf62e8b66f49a822ff09bace8'],
  [21640, '280000004800000090000000010020000000000000510000', 'fb36a275893c257eeeac11787337e4b1'],
  [38056, '2800000060000000c0000000010020000000000000900000', '2703bc1d15b9d10d7918c60f1a5eff55'],
  [67624, '280000008000000000010000010020000000000000000100', '1b44d283144ce678a9ebad746b337053'],
  [524295, '89504e470d0a1a0a0000000d494844520000040000000400', 'e079dcc34124556005c6906e57e2b50c'],
  [527450, '89504e470d0a1a0a0000000d494844520000040000000400', 'aefea7d5476d320062e22f6118e2d205'],
  [1393061, '89504e470d0a1a0a0000000d494844520000040000000400', 'fcfbb101227f2e1661e83ec6a00f555e'],
]

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 32)

/** How many old pictures are in these bytes, at any place. */
export function oldPictures(bytes, list = OLD) {
  let found = 0
  for (const [length, start, hash] of list) {
    const first = Buffer.from(start, 'hex')
    for (let at = bytes.indexOf(first); at >= 0; at = bytes.indexOf(first, at + 1)) {
      if (sha(bytes.subarray(at, at + length)) === hash) found++
    }
  }
  return found
}

export const picturesOf = (ico) => Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
  const from = ico.readUInt32LE(18 + 16 * i)
  return ico.subarray(from, from + ico.readUInt32LE(14 + 16 * i))
})

const filesIn = (path) => (statSync(path).isDirectory()
  ? readdirSync(path, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))
  : [path])

/** What is wrong, one sentence for each file. */
export function check(paths, ico = readFileSync(resolve(import.meta.dirname, '../build/icon.ico'))) {
  const files = paths.flatMap(filesIn)
  const exes = files.filter((file) => /whisperio[^\\/]*\.exe$/i.test(file))
  const wrong = files.flatMap((file) => {
    const bytes = readFileSync(file)
    const old = oldPictures(bytes)
    const missing = exes.includes(file) ? picturesOf(ico).filter((picture) => !bytes.includes(picture)).length : 0
    return [...(old ? [`${file}: ${old} pictures of the old icon`] : []), ...(missing ? [`${file}: ${missing} pictures of the new icon are missing`] : [])]
  })
  return { files: files.length, exes: exes.length, wrong }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { files, exes, wrong } = check(process.argv.slice(2))
  for (const line of wrong) console.log(`FAIL ${line}`)
  console.log(`${wrong.length || !exes ? 'FAIL' : 'PASS'}: ${files} files, ${exes} programs with the icon`)
  process.exit(wrong.length || !exes ? 1 : 0)
}
