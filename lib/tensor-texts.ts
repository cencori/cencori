/**
 * An answer as a person texts it: each paragraph a bubble of its own, so a long answer arrives as a
 * few messages rather than one wall. What belongs together stays together: a code block or a table
 * whole, a lead-in ("Real:", a heading) with what it introduces, and a message it answers, quoted
 * ("> "), on top of the answer. The apps split the same way (tensor-by-cencori app/(account)/chat/texts.ts,
 * tensor-mobile src/lib/texts.ts): a change here belongs there too.
 */
export function asTexts(text: string): string[] {
  const whole = text.trim()
  if (!whole) return []
  const bubbles: string[] = []
  let lead: string | null = null
  // Whether the last bubble is a draft: a draft's paragraphs, quoted apart, stay one draft.
  let drafting = false
  const all = blocks(whole).flatMap(splitFence).flatMap(splitTrailingQuote)
  for (const [at, block] of all.entries()) {
    // Words in a code block are a draft too (text to copy, not code): whole, on a card of its own.
    if (fencedDraft(block) !== null) {
      if (lead) bubbles.push(lead)
      bubbles.push(block)
      lead = null
      drafting = false
      continue
    }
    // An answer that opens with a draft, before any words of its own: not their message quoted back.
    if (at === 0 && isOpeningDraft(block, all[1])) {
      bubbles.push(block)
      drafting = true
      continue
    }
    // A quote further down is not their message answered but something written for them (a draft
    // to send): a bubble of its own, after its lead-in in its own, drawn as a card (draftText).
    if (at > 0 && isQuote(block) && !(!lead && isAnswered(block, all[at + 1]))) {
      if (drafting && !lead) bubbles[bubbles.length - 1] += `\n>\n${block}`
      else {
        if (lead) bubbles.push(lead)
        bubbles.push(block)
      }
      lead = null
      drafting = true
      continue
    }
    drafting = false
    if (isLead(block)) {
      lead = lead ? `${lead}\n\n${block}` : block
      continue
    }
    bubbles.push(lead ? `${lead}\n\n${block}` : block)
    lead = null
  }
  // A lead-in with nothing after it is a bubble of its own.
  if (lead) bubbles.push(lead)
  return bubbles
}

/** The answer's paragraphs, with a code block kept whole however many blank lines are in it. */
function blocks(text: string): string[] {
  const out: string[] = []
  let fence: string[] | null = null
  for (const paragraph of text.split(/\n\s*\n/)) {
    const fences = (paragraph.match(/```/g) ?? []).length
    if (fence) {
      fence.push(paragraph)
      if (fences % 2 === 1) {
        out.push(fence.join('\n\n'))
        fence = null
      }
    } else if (fences % 2 === 1) {
      fence = [paragraph]
    } else if (paragraph.trim()) {
      out.push(paragraph.trim())
    }
  }
  if (fence) out.push(fence.join('\n\n'))
  return out
}

/**
 * A quote that opens an answer and is a draft: it runs to several paragraphs, or longer than a
 * message is ever quoted (the apps quote its first 280 characters).
 */
function isOpeningDraft(block: string, next: string | undefined): boolean {
  if (!isQuote(block)) return false
  return block.length > 320 || block.split('\n').some((line) => /^>\s*$/.test(line)) || (next !== undefined && isQuote(next))
}

/** A code block with words right against it, no blank line between: the words and the block, apart, when the block is a draft. */
function splitFence(block: string): string[] {
  const match = /^([\s\S]*?)(^```[^\n`]*\n[\s\S]*?(?:^```[ \t]*$|(?![\s\S])))([\s\S]*)$/m.exec(block)
  if (!match || fencedDraft(match[2]!.trim()) === null) return [block]
  return [match[1]!.trim(), match[2]!.trim(), ...(match[3]!.trim() ? splitFence(match[3]!.trim()) : [])].filter(Boolean)
}

/** The words of a block that is one code block holding text for them to copy or send, or null when it is code. */
function fencedDraft(block: string): string | null {
  const match = /^```([^\n`]*)\n([\s\S]*?)(?:\n?```[ \t]*)?$/.exec(block)
  if (!match) return null
  const language = match[1]!.trim().toLowerCase()
  const body = match[2]!.trim()
  if (!body || /^```/m.test(body)) return null
  if (/^(email|message|tweet|post)$/.test(language)) return body
  if (!/^(|text|txt|plain|plaintext|markdown|md)$/.test(language)) return null
  return isWords(body) ? body : null
}

/** Whether a text reads as sentences rather than code, a command, a log or a file tree. */
function isWords(text: string): boolean {
  const plain = text.replace(/https?:\/\/\S+/g, '')
  if (/[{}<>|\\├└│]|=>|==|\w\(\)|;\s*$|^\s*(\$ |#!|\/\/|at \S+ \()|\b\w*(Error|Exception):/m.test(plain)) return false
  const sentence = /\p{L}[.!?…]["'”’)]*(\s|$)/u.test(plain) || /^(hi|hello|hey|dear)\b/i.test(plain)
  return sentence && (plain.match(/\p{L}[\p{L}'’-]*/gu) ?? []).length >= 4
}

/**
 * A paragraph of text whose last lines are quoted ("Same slot, shorter:" and the draft right under
 * it, no blank line between): the text and the quote, apart, so the quote is a draft like any other.
 */
function splitTrailingQuote(block: string): string[] {
  const lines = block.split('\n')
  const first = lines.findIndex((line) => /^>\s?/.test(line))
  if (first <= 0 || !lines.slice(first).every((line) => /^>\s?/.test(line))) return [block]
  return [lines.slice(0, first).join('\n').trim(), lines.slice(first).join('\n')]
}

/**
 * A quote in the middle of an answer that is one of their messages, answered by the paragraph under
 * it, and not a draft: one short line with nothing introducing it ("Here is a draft:") and words
 * after it. A draft is led into, runs longer, or ends the answer.
 */
function isAnswered(quote: string, next: string | undefined): boolean {
  return !quote.includes('\n') && quote.length <= 160 && next !== undefined && !isQuote(next) && !isLead(next)
}

/** What only leads into the next paragraph: a quote of their message, a heading, or a line ending in a colon. */
function isLead(block: string): boolean {
  if (isQuote(block)) return true
  if (/^#{1,6}\s/.test(block) && !block.includes('\n')) return true
  return !block.includes('\n') && block.length <= 120 && /:\*{0,2}$/.test(block)
}

/** A block quoted line by line ("> "). */
function isQuote(block: string): boolean {
  return block.split('\n').every((line) => /^>\s?/.test(line))
}

/** At most this many messages for one answer; what is left goes together in the last. */
const MOST = 6

/**
 * An answer sent as texts while it is still being written: each bubble goes once the next has begun,
 * or when Tensor stops writing to go and do something (`pause`), so nobody waits for the whole of it.
 * `deliver` sends one; they go in order, one after the other.
 */
export function inTexts(deliver: (text: string, first: boolean) => Promise<unknown>, most = MOST) {
  let written = ''
  let taken = 0
  let count = 0
  let line: Promise<unknown> = Promise.resolve()
  const push = (text: string) => {
    const first = count === 0
    count += 1
    line = line.then(() => deliver(text, first)).catch((error: unknown) => console.error('[Tensor Texts] One could not be sent', error instanceof Error ? error.message : error))
  }
  const go = (all: boolean) => {
    const bubbles = asTexts(written)
    const until = all ? bubbles.length : bubbles.length - 1
    while (taken < until) {
      if (count < most - 1) push(bubbles[taken++]!)
      else {
        // The last one waits for the rest of what is being written, and takes it all.
        if (all) push(bubbles.slice(taken).join('\n\n'))
        if (all) taken = bubbles.length
        break
      }
    }
  }
  return {
    add(text: string) {
      written += text
      if (text.includes('\n')) go(false)
    },
    pause() {
      go(true)
      written = ''
      taken = 0
    },
    /** All of it sent; how many messages it made. */
    async end(): Promise<number> {
      go(true)
      written = ''
      taken = 0
      await line
      return count
    },
  }
}
