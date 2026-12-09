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
 * A model behind the gateway slips into it now and then. Shown, it is nonsense to them and nothing
 * runs; so a conversation holds it back as it streams (dsmlStart) and runs what it meant (dsmlCalls).
 */

/** Where such markup starts in text, or -1: `<｜DSML｜` with full-width or plain bars, spaced or not. */
export function dsmlStart(text: string): number {
  return text.search(/<\s*(?:[｜|]\s*){1,2}DSML/);
}

/**
 * How much of the end of `text` could be the start of such markup, still arriving: held back from
 * being shown until the next piece says. 0 when nothing at its end could be.
 */
export function dsmlMaybe(text: string): number {
  const last = text.lastIndexOf("<");
  if (last === -1) return 0;
  const tail = text.slice(last);
  if (tail.length > 12) return 0;
  return /^<\s*((?:[｜|]\s*){1,2}(D(S(M(L)?)?)?)?)?$/.test(tail) ? tail.length : 0;
}

export type DsmlCall = { id: string; type: "function"; function: { name: string; arguments: string } };

const INVOKE = /<[^<>]*?DSML[^<>]*?invoke\s+name\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/[^<>]*?DSML[^<>]*?invoke\s*>/g;
const PARAMETER = /<[^<>]*?DSML[^<>]*?parameter\s+name\s*=\s*"([^"]+)"(?:\s+string\s*=\s*"(true|false)")?\s*>([\s\S]*?)<\/[^<>]*?DSML[^<>]*?parameter\s*>/g;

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
  return calls;
}
