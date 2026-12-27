// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * A part of a workbook as the elements in it. A browser reads XML itself; a server has nothing that
 * does, so there it is read here, into as much of an element as the readers of a workbook ask for.
 */

type Named = { localName: string; name: string; value: string }

const ENTITIES: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' }
const plain = (text: string): string =>
  text.includes('&')
    ? text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) =>
        hex
          ? String.fromCodePoint(Number.parseInt(hex, 16))
          : code
            ? String.fromCodePoint(Number(code))
            : (ENTITIES[name] ?? all),
      )
    : text
const local = (name: string): string => name.slice(name.indexOf(':') + 1)

export class Branch {
  readonly attributes: Named[] = []
  readonly children: Branch[] = []
  readonly localName: string
  /** Its words and its elements, in the order they come. */
  readonly inside: (Branch | string)[] = []

  constructor(
    readonly tagName: string,
    readonly parentElement: Branch | null,
  ) {
    this.localName = local(tagName)
  }

  get textContent(): string {
    return this.inside.map((one) => (typeof one === 'string' ? one : one.textContent)).join('')
  }

  getAttribute(name: string): string | null {
    return this.attributes.find((one) => one.name === name)?.value ?? null
  }

  getElementsByTagName(name: string): Branch[] {
    const out: Branch[] = []
    const walk = (from: Branch) => {
      for (const one of from.children) {
        if (name === '*' || one.tagName === name) out.push(one)
        walk(one)
      }
    }
    walk(this)
    return out
  }
}

const PIECES =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|</g

/** Null when it is not whole XML. */
export function grown(xml: string): Branch | null {
  let root: Branch | null = null
  let at: Branch | null = null
  for (const [piece, data, closed, opened, given = '', alone, words] of xml.matchAll(PIECES)) {
    if (opened) {
      const branch: Branch = new Branch(opened, at)
      for (const [, name = '', one, other] of given.matchAll(
        /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      ))
        branch.attributes.push({
          localName: local(name),
          name,
          value: plain((one ?? other ?? '').replace(/[\t\r\n]/g, ' ')),
        })
      if (at) {
        at.children.push(branch)
        at.inside.push(branch)
      } else if (root) return null
      else root = branch
      if (!alone) at = branch
    } else if (closed) {
      if (at?.tagName !== closed) return null
      at = at.parentElement
    } else if (data !== undefined) at?.inside.push(data)
    else if (words !== undefined) at?.inside.push(plain(words.replace(/\r\n?/g, '\n')))
    else if (piece === '<') return null
  }
  return at ? null : root
}

/** The first element of some XML, or null when it is not whole. */
export function treeOf(xml: string): Element | null {
  if (typeof DOMParser === 'undefined') return grown(xml) as unknown as Element | null
  const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement
  return root.getElementsByTagName('parsererror').length || root.localName === 'parsererror'
    ? null
    : root
}
