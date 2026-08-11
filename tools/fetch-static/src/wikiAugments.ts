/**
 * League wiki fallback for augment effect text.
 *
 * CDragon's cdragon/arena/en_us.json is a SUBSET — it lagged ~30 live Arena
 * augments (Glass Cannon, Mercy, Kill Secured...), and cherry-augments.json
 * supplies their names but no descriptions. The wiki's Module:ArenaAugmentData
 * is the authoritative Arena list WITH effect text, so it fills exactly that
 * gap: cards we can already recognize but know nothing about.
 *
 * CDragon always wins where it has an entry — it is the game's own data. The
 * wiki is consulted only for augments CDragon omits.
 */

export const WIKI_AUGMENT_DATA_URL =
  'https://wiki.leagueoflegends.com/en-us/Module:ArenaAugmentData/data?action=raw';

export interface WikiAugment {
  name: string;
  description: string;
  tier: string | null;
}

/**
 * Wiki markup -> plain effect text. Templates nest ({{sti|{{as|70% health}}}}),
 * so template and link stripping repeat to a fixed point rather than running
 * once. Anything unrecognised degrades to its inner text instead of being
 * dropped, so a new template never silently deletes an effect clause.
 */
export function stripWikiMarkup(raw: string): string {
  let s = raw;
  // escaped sequences from the Lua source
  s = s.replace(/\\"/g, '"').replace(/\\n/g, ' ').replace(/\\t/g, ' ');
  // file/image embeds carry no effect meaning
  s = s.replace(/\[\[File:[^\]]*\]\]/gi, ' ');
  for (let i = 0; i < 8; i++) {
    const before = s;
    // [[Page|Label]] -> Label ; [[Page]] -> Page
    s = s.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2');
    s = s.replace(/\[\[([^\]]*)\]\]/g, '$1');
    // {{tpl|a|b}} -> keep the most descriptive argument:
    //   tt/tip/as/sti/fd/ai -> first arg (the visible text)
    //   pp/pp2 -> first arg (the value range)
    s = s.replace(/\{\{\s*(?:tt|tip|as|sti|fd|ai|ft|nlt|ii|si|ci|pp|pp2|g|gold|math|tooltip)\s*\|([^{}|]*)(?:\|[^{}]*)?\}\}/gi, '$1');
    // any remaining single-level template: keep its last pipe-segment
    s = s.replace(/\{\{([^{}]*)\}\}/g, (_m, inner: string) => {
      const parts = String(inner).split('|');
      return parts.length > 1 ? parts[parts.length - 1]! : '';
    });
    if (s === before) break;
  }
  s = s.replace(/'''([^']*)'''/g, '$1').replace(/''([^']*)''/g, '$1');
  s = s.replace(/<[^>]*>/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Parse the Lua data module. Entries are single-tab indented at the top level:
 *   \t["Name"] = { ["description"] = "...", ["tier"] = "Gold", ... }
 */
export function parseWikiAugmentModule(lua: string): WikiAugment[] {
  const entryRe = /\n\t\["((?:[^"\\]|\\.)*)"\]\s*=\s*\{/g;
  const starts: Array<{ name: string; idx: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = entryRe.exec(lua)) !== null) {
    starts.push({ name: m[1]!.replace(/\\"/g, '"'), idx: m.index + m[0].length });
  }
  const descRe = /\["description"\]\s*=\s*"((?:[^"\\]|\\.)*)"/;
  const tierRe = /\["tier"\]\s*=\s*"([^"]*)"/;
  const out: WikiAugment[] = [];
  for (let i = 0; i < starts.length; i++) {
    const body = lua.slice(starts[i]!.idx, i + 1 < starts.length ? starts[i + 1]!.idx : lua.length);
    const d = body.match(descRe);
    if (d === null) continue;
    const description = stripWikiMarkup(d[1]!);
    if (description.length === 0) continue;
    const t = body.match(tierRe);
    out.push({ name: starts[i]!.name, description, tier: t !== null ? t[1]! : null });
  }
  return out;
}
