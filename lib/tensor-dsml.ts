/**
 * Tool calls a model wrote as text in DeepSeek's own markup, instead of as tool calls:
 *
 *   <｜DSML｜function_calls>
 *   <｜DSML｜invoke name="use_app">
 *   <｜DSML｜parameter name="app" string="true">Zoho Mail</｜DSML｜parameter>
 *   <｜DSML｜parameter name="input" string="false">{"limit": 25}</｜DSML｜parameter>
 *   </｜DSML｜invoke>
 *   </｜DSML｜function_calls>
 *
 * or in the plain form of the same thing, sometimes only the end of it:
 *
 *   <invoke name="react"><parameter name="emoji">🔥</parameter></invoke>
 *   <parameter name="emoji">🔥
 *
 * A model behind the gateway slips into it now and then. Shown, it is nonsense to them and nothing
 * runs; so a conversation holds it back as it streams (dsmlStart) and runs what it meant (dsmlCalls).
 */

const PLAIN = /<(?:antml:)?(?:function_calls\s*>|(?:invoke|parameter)\s+name\s*=)/g;
const PLAIN_OPENERS = ["function_calls>", "invoke name=", "parameter name="].flatMap((tag) => ["", "antml:"].map((space) => `<${space}${tag}`));

/** Whether what comes after `text` is inside code: markup shown there on purpose is theirs to read. */
function inCode(text: string): boolean {
  if ((text.match(/```/g)?.length ?? 0) % 2 === 1) return true;
  const line = text.slice(text.lastIndexOf("\n") + 1).replace(/```/g, "");
  return (line.match(/`/g)?.length ?? 0) % 2 === 1;
}

/**
 * Where such markup starts in text, or -1: `<｜DSML｜` with full-width or plain bars, spaced or not,
 * or the plain form outside of code. `before` is what the answer said ahead of `text`.
 */
export function dsmlStart(text: string, before = ""): number {
  const marked = text.search(/<\s*(?:[｜|]\s*){1,2}DSML/);
  for (const plain of text.matchAll(PLAIN)) {
    if (marked >= 0 && marked < plain.index) break;
    if (!inCode(before + text.slice(0, plain.index))) return plain.index;
  }
  return marked;
}

/**
 * How much of the end of `text` could be the start of such markup, still arriving: held back from
 * being shown until the next piece says. 0 when nothing at its end could be.
 */
export function dsmlMaybe(text: string): number {
  const last = text.lastIndexOf("<");
  if (last === -1) return 0;
  const tail = text.slice(last);
  if (PLAIN_OPENERS.some((opener) => opener.startsWith(tail))) return tail.length;
  if (tail.length > 12) return 0;
  return /^<\s*((?:[｜|]\s*){1,2}(D(S(M(L)?)?)?)?)?$/.test(tail) ? tail.length : 0;
}

/**
 * Splits an answer as it streams: `feed` gives back the words that may be shown, and what comes from
 * the markup on is kept aside. `end`, once it is over, gives the last words held back, and the markup.
 */
export function dsmlGate() {
  let said = "";
  let held = "";
  let leak: string | null = null;
  return {
    feed(text: string): string {
      if (leak !== null) {
        leak += text;
        return "";
      }
      const piece = held + text;
      const at = dsmlStart(piece, said);
      const upTo = at >= 0 ? at : piece.length - dsmlMaybe(piece);
      const shown = piece.slice(0, upTo);
      if (at >= 0) leak = piece.slice(at);
      held = at >= 0 ? "" : piece.slice(upTo);
      said += shown;
      return shown;
    },
    end(): { rest: string; leak: string | null } {
      const rest = held;
      held = "";
      return { rest, leak };
    },
  };
}

export type DsmlCall = { id: string; type: "function"; function: { name: string; arguments: string } };

const INVOKE = /<[^<>]*?DSML[^<>]*?invoke\s+name\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/[^<>]*?DSML[^<>]*?invoke\s*>/g;
const PARAMETER = /<[^<>]*?DSML[^<>]*?parameter\s+name\s*=\s*"([^"]+)"(?:\s+string\s*=\s*"(true|false)")?\s*>([\s\S]*?)<\/[^<>]*?DSML[^<>]*?parameter\s*>/g;

const PLAIN_INVOKE = /<(?:antml:)?invoke\s+name\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/(?:antml:)?invoke\s*>/g;
const PLAIN_PARAMETER = /<(?:antml:)?parameter\s+name\s*=\s*"([^"]+)"[^<>]*>([\s\S]*?)<\/(?:antml:)?parameter\s*>/g;
/** All that is left of a reaction: which tool it was is lost, but only a reaction is an emoji. */
const BARE_REACTION = /<(?:antml:)?parameter\s+name\s*=\s*"emoji"\s*>\s*([^<\s]{1,16})\s*(?:<\/[^<>]*>\s*)*$/;

function plainCalls(text: string): { name: string; args: Record<string, unknown> }[] {
  const calls = [...text.matchAll(PLAIN_INVOKE)].map((invoke) => ({
    name: invoke[1]!.trim(),
    args: Object.fromEntries(
      [...invoke[2]!.matchAll(PLAIN_PARAMETER)].map(([, key, raw]) => {
        const value = raw!.trim();
        if (!/^(?:[[{]|(?:true|false|-?\d+(?:\.\d+)?)$)/.test(value)) return [key!.trim(), value];
        try {
          return [key!.trim(), JSON.parse(value) as unknown];
        } catch {
          return [key!.trim(), value];
        }
      }),
    ),
  }));
  if (calls.length || /<(?:antml:)?invoke/.test(text)) return calls;
  const emoji = BARE_REACTION.exec(text)?.[1];
  return emoji ? [{ name: "react", args: { emoji } }] : [];
}

/** An answer kept before such markup was caught: its words, and the reaction it meant, if any. */
export function withoutBareReaction(text: string): { text: string; emoji: string | null } {
  const found = BARE_REACTION.exec(text);
  if (!found || inCode(text.slice(0, found.index))) return { text, emoji: null };
  return { text: text.slice(0, found.index).trimEnd(), emoji: found[1]! };
}

/** The calls written in the markup, as tool calls; none when it is cut off or unreadable. */
export function dsmlCalls(text: string, idPrefix = "dsml"): DsmlCall[] {
  const calls: DsmlCall[] = [];
  for (const invoke of text.matchAll(INVOKE)) {
    const name = invoke[1]!.trim();
    if (!/^[a-z_][a-z0-9_]{0,63}$/i.test(name)) continue;
    const args: Record<string, unknown> = {};
    for (const parameter of invoke[2]!.matchAll(PARAMETER)) {
      const key = parameter[1]!.trim();
      const raw = parameter[3]!.trim();
      if (parameter[2] === "false") {
        try {
          args[key] = JSON.parse(raw);
          continue;
        } catch {
          // Not JSON after all: kept as written.
        }
      }
      args[key] = raw;
    }
    calls.push({ id: `${idPrefix}_${calls.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
  }
  if (!calls.length) {
    for (const { name, args } of plainCalls(text)) {
      if (!/^[a-z_][a-z0-9_]{0,63}$/i.test(name)) continue;
      calls.push({ id: `${idPrefix}_${calls.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
    }
  }
  return calls;
}
