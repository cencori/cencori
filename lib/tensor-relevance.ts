/**
 * How near something said once is to what is being talked about now, by its words. Rare words count
 * for more than common ones, and a word said ten times is not ten times the match. Used to choose
 * what Tensor is shown of a person's other conversations (lib/tensor-other-conversations.ts) and to
 * put the best match first when it searches them (lib/tensor-memory.ts).
 */

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

const STOP = new Set(
  (
    "a an and the for are but not you all can her was one our out has have had this that with from they will would there their what when which who how " +
    "about into your just like make made want need use using then them than been also some more very please could should does did done get got let lets " +
    "is it its i'm im i me my we us he she his him of to in on at by as or if so do be am were being up no yes ok okay yeah hey hi hello thanks thank " +
    "it's that's don't can't i've i'll you're what's let's here now go going know think say said tell see look good great sure right really still even " +
    "because where why any much many lot thing things something anything way well too only same other over back"
  ).split(" "),
);

/** A word's stem, roughly: "generators", "generator" and "quoted", "quote" meet. */
function stem(word: string): string {
  if (word.length < 5 || /\d/.test(word)) return word;
  return word
    .replace(/ies$/, "y")
    .replace(/(?<!s)s$/, "")
    .replace(/(ing|ed)$/, "")
    .replace(/e$/, "");
}

/** The words of a text that say what it is about, stemmed, in order, repeats kept. */
export function termsOf(text: string): string[] {
  return (text.toLowerCase().match(WORD) ?? [])
    .map((word) => word.replace(/’/g, "'"))
    .filter((word) => !STOP.has(word) && (word.length > 2 || /\d/.test(word)))
    .map((word) => stem(word.replace(/'s$/, "")));
}

/** What to look for: each term and how much it counts. */
export type Wanted = Map<string, number>;

/** `said` is the message itself; `around` what was being said before it, which counts for less. */
export function wantedFrom(said: string, around: string[] = []): Wanted {
  const wanted: Wanted = new Map();
  for (const term of around.flatMap(termsOf)) wanted.set(term, 0.35);
  for (const term of termsOf(said)) wanted.set(term, 1);
  return wanted;
}

/**
 * Those that bear on what is wanted, nearest first. One passing word of the talk around the message
 * is not enough: it takes a word of the message itself, or two of what surrounds it.
 */
export function nearest<T>(wanted: Wanted, items: T[], textOf: (item: T) => string): { item: T; score: number }[] {
  if (!wanted.size || !items.length) return [];
  const read = items.map((item) => {
    const counts = new Map<string, number>();
    const terms = termsOf(textOf(item));
    for (const term of terms) if (wanted.has(term)) counts.set(term, (counts.get(term) ?? 0) + 1);
    return { item, counts, length: terms.length };
  });
  const holding = new Map<string, number>();
  for (const { counts } of read) for (const term of counts.keys()) holding.set(term, (holding.get(term) ?? 0) + 1);
  const average = read.reduce((sum, one) => sum + one.length, 0) / read.length || 1;
  return read
    .flatMap(({ item, counts, length }) => {
      if (!counts.size || (counts.size < 2 && ![...counts.keys()].some((term) => wanted.get(term) === 1))) return [];
      let score = 0;
      for (const [term, count] of counts) {
        const rare = Math.log(1 + items.length / (holding.get(term) ?? 1));
        score += wanted.get(term)! * rare * ((count * 2.2) / (count + 1.2 * (0.4 + 0.6 * (length / average))));
      }
      return [{ item, score }];
    })
    .sort((a, b) => b.score - a.score);
}

/** The stretch of a text that holds the most of what is wanted, on one line. */
export function bestPart(text: string, wanted: Wanted, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const hits = [...flat.matchAll(WORD)].flatMap((match) => {
    const weight = wanted.get(termsOf(match[0])[0] ?? "");
    return weight ? [{ at: match.index, weight }] : [];
  });
  let start = 0;
  let best = 0;
  for (const { at } of hits) {
    const from = Math.max(0, at - 60);
    const seen = hits.filter((hit) => hit.at >= from && hit.at < from + max).reduce((sum, hit) => sum + hit.weight, 0);
    if (seen > best) [best, start] = [seen, from];
  }
  start = Math.min(start, flat.length - max);
  if (start > 0) start = flat.indexOf(" ", start) + 1 || start;
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + max).trim()}${start + max < flat.length ? "…" : ""}`;
}
