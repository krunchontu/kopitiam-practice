import {
  CHECKED_MENU,
  type BaseDrinkKey,
  type MilkModifierKey,
  type StrengthModifierKey,
  type SugarModifierKey,
} from './menu.js';

export interface CanonicalOrder {
  readonly base: BaseDrinkKey;
  readonly milk: MilkModifierKey | null;
  readonly sugar: SugarModifierKey | null;
  readonly strength: StrengthModifierKey | null;
  readonly iced: boolean;
  readonly canonical: string;
}

/**
 * Whole-word / whole-phrase speech-transcription aliases.
 * Order matters: base aliases (e.g. "copy" -> "kopi", "tay" -> "teh") run before compound aliases.
 */
const ALIAS_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bcopy\b/g, 'kopi'],
  [/\btay\b/g, 'teh'],
  [/\bkopi\s+see\b/g, 'kopi c'],
  [/\bkopi\s+oh\b/g, 'kopi o'],
  [/\bko\s+song\b/g, 'kosong'],
  [/\bsiu\s+dai\b/g, 'siew dai'],
  [/\bsio\s+dai\b/g, 'siew dai'],
  [/\bga\s+dai\b/g, 'gah dai'],
  [/\bgao\b/g, 'gau'],
  [/\bdilo\b/g, 'di lo'],
  [/\bdee\s+lo\b/g, 'di lo'],
  [/\bbeng\b/g, 'peng'],
  [/\byuen\s+yeung\b/g, 'yuan yang'],
];

/**
 * Permitted conversational filler words removed via exact whole-word match.
 * Negations (don't, do, not, no, never, etc.) are intentionally NOT included.
 */
const FILLER_WORDS: ReadonlySet<string> = new Set([
  'please',
  'one',
  'cup',
  'uncle',
  'can',
  'i',
  'have',
  'want',
  'lah',
  'boss',
  'ah',
  'a',
  'the',
  'me',
  'give',
  'and',
  'then',
  'ok',
  'okay',
  'thanks',
  'thank',
  'you',
]);

// Build lookup tables dynamically from CHECKED_MENU so menu.ts remains the single source of truth.
const BASE_ENTRIES: ReadonlyArray<{ tokens: string[]; key: BaseDrinkKey }> = (
  Object.keys(CHECKED_MENU.bases) as BaseDrinkKey[]
)
  .map((key) => ({
    key,
    tokens: key.toLowerCase().split(/\s+/),
  }))
  // Match multi-word bases (e.g. "kopi tarik", "teh tarik", "yuan yang") before single-word bases ("kopi", "teh").
  .sort((a, b) => b.tokens.length - a.tokens.length);

const MILK_MAP: ReadonlyMap<string, MilkModifierKey> = new Map(
  (Object.keys(CHECKED_MENU.milk) as MilkModifierKey[]).map((key) => [key.toLowerCase(), key])
);

const SUGAR_ENTRIES: ReadonlyArray<{ tokens: string[]; key: SugarModifierKey }> = (
  Object.keys(CHECKED_MENU.sugar) as SugarModifierKey[]
)
  .map((key) => ({
    key,
    tokens: key.toLowerCase().split(/\s+/),
  }))
  .sort((a, b) => b.tokens.length - a.tokens.length);

const STRENGTH_ENTRIES: ReadonlyArray<{ tokens: string[]; key: StrengthModifierKey }> = (
  Object.keys(CHECKED_MENU.strength) as StrengthModifierKey[]
)
  .map((key) => ({
    key,
    tokens: key.toLowerCase().split(/\s+/),
  }))
  .sort((a, b) => b.tokens.length - a.tokens.length);

const TEMP_TOKEN = (Object.keys(CHECKED_MENU.temperature)[0] ?? 'peng').toLowerCase();

/**
 * Normalise learner text while preserving negation contractions (e.g. "don't", "can't").
 */
export function normaliseOrderText(raw: string): string {
  if (!raw) return '';

  let text = raw.toLowerCase();

  // Replace hyphens and common dashes with spaces so "kopi-c" becomes "kopi c".
  text = text.replace(/[-–—]/g, ' ');

  // Normalize curly apostrophes to straight apostrophe.
  text = text.replace(/[’‘]/g, "'");

  // Remove punctuation EXCEPT apostrophes that sit between letters (e.g. don't, can't).
  text = text.replace(/[^a-z0-9\s']/g, ' ');
  text = text.replace(/(^|\s)'+|'+(\s|$)/g, ' ');

  // Collapse whitespace.
  text = text.replace(/\s+/g, ' ').trim();

  // Apply whole-word / whole-phrase aliases.
  for (const [pattern, replacement] of ALIAS_RULES) {
    text = text.replace(pattern, replacement);
  }

  return text.replace(/\s+/g, ' ').trim();
}

function matchTokensAt(tokens: string[], index: number, target: string[]): boolean {
  if (index + target.length > tokens.length) return false;
  for (let i = 0; i < target.length; i++) {
    if (tokens[index + i] !== target[i]) return false;
  }
  return true;
}

export function formatCanonicalOrder(
  base: BaseDrinkKey,
  milk: MilkModifierKey | null,
  sugar: SugarModifierKey | null,
  strength: StrengthModifierKey | null,
  iced: boolean
): string {
  const head = milk ? `${base}-${milk}` : base;
  const parts: string[] = [head];
  if (sugar) parts.push(sugar);
  if (strength) parts.push(strength);
  if (iced) parts.push('peng');
  return parts.join(' ');
}

/**
 * Deterministically parse a learner utterance into a single CanonicalOrder from CHECKED_MENU,
 * or return null if invalid, ambiguous, negated, or containing unknown/conflicting/duplicate tokens.
 */
export function parseOrder(text: string): CanonicalOrder | null {
  if (typeof text !== 'string') return null;

  const normalised = normaliseOrderText(text);
  if (!normalised) return null;

  const tokens = normalised
    .split(' ')
    .filter((token) => token.length > 0 && !FILLER_WORDS.has(token));

  if (tokens.length === 0) return null;

  let index = 0;

  // 1. Parse required BASE drink at start of remaining tokens.
  let base: BaseDrinkKey | null = null;
  for (const entry of BASE_ENTRIES) {
    if (matchTokensAt(tokens, index, entry.tokens)) {
      base = entry.key;
      index += entry.tokens.length;
      break;
    }
  }
  if (!base) return null;

  // 2. Parse optional MILK modifier immediately after BASE.
  let milk: MilkModifierKey | null = null;
  if (index < tokens.length) {
    const candidateMilk = MILK_MAP.get(tokens[index]);
    if (candidateMilk) {
      milk = candidateMilk;
      index += 1;
    }
  }

  // 3. Parse optional SUGAR, STRENGTH, and PENG modifiers in any valid sequence.
  //    Every remaining token must be consumed; duplicates, conflicts, extra milk, extra base,
  //    or any unknown word immediately rejects the entire utterance.
  let sugar: SugarModifierKey | null = null;
  let strength: StrengthModifierKey | null = null;
  let iced = false;

  while (index < tokens.length) {
    // Reject extra or misplaced milk modifiers (e.g. "kopi o c", "kopi c c", "kopi kosong c").
    if (MILK_MAP.has(tokens[index])) {
      return null;
    }

    // Try matching sugar modifiers.
    let matchedSugar: { key: SugarModifierKey; length: number } | null = null;
    for (const entry of SUGAR_ENTRIES) {
      if (matchTokensAt(tokens, index, entry.tokens)) {
        matchedSugar = { key: entry.key, length: entry.tokens.length };
        break;
      }
    }
    if (matchedSugar) {
      if (sugar !== null) return null; // duplicate or conflicting sugar modifier
      sugar = matchedSugar.key;
      index += matchedSugar.length;
      continue;
    }

    // Try matching strength modifiers.
    let matchedStrength: { key: StrengthModifierKey; length: number } | null = null;
    for (const entry of STRENGTH_ENTRIES) {
      if (matchTokensAt(tokens, index, entry.tokens)) {
        matchedStrength = { key: entry.key, length: entry.tokens.length };
        break;
      }
    }
    if (matchedStrength) {
      if (strength !== null) return null; // duplicate or conflicting strength modifier
      strength = matchedStrength.key;
      index += matchedStrength.length;
      continue;
    }

    // Try matching temperature modifier ("peng").
    if (tokens[index] === TEMP_TOKEN) {
      if (iced) return null; // duplicate peng
      iced = true;
      index += 1;
      continue;
    }

    // Unknown token, negation, extra drink, or extra commentary -> reject.
    return null;
  }

  const canonical = formatCanonicalOrder(base, milk, sugar, strength, iced);
  return {
    base,
    milk,
    sugar,
    strength,
    iced,
    canonical,
  };
}

/**
 * Generate the human-readable order-card meaning strictly from CHECKED_MENU.
 */
export function describeOrder(order: CanonicalOrder): string {
  const baseDesc = CHECKED_MENU.bases[order.base];
  const baseWithStrength = order.strength
    ? `${CHECKED_MENU.strength[order.strength]} ${baseDesc}`
    : baseDesc;

  const milkDesc = order.milk ? CHECKED_MENU.milk[order.milk] : CHECKED_MENU.defaults.milk;
  const sugarDesc = order.sugar ? CHECKED_MENU.sugar[order.sugar] : CHECKED_MENU.defaults.sugar;

  const parts = [baseWithStrength, milkDesc, sugarDesc];
  if (order.iced) {
    parts.push(CHECKED_MENU.temperature.peng);
  }

  return parts.join(', ');
}
