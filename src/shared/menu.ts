export type BaseDrinkKey =
  | 'Kopi'
  | 'Teh'
  | 'Yuan Yang'
  | 'Kopi Tarik'
  | 'Teh Tarik';

export type MilkModifierKey = 'O' | 'C';
export type SugarModifierKey = 'kosong' | 'siew dai' | 'gah dai';
export type StrengthModifierKey = 'gau' | 'po' | 'di lo';
export type TemperatureModifierKey = 'peng';

export interface CheckedMenu {
  readonly bases: Readonly<Record<BaseDrinkKey, string>>;
  readonly milk: Readonly<Record<MilkModifierKey, string>>;
  readonly sugar: Readonly<Record<SugarModifierKey, string>>;
  readonly strength: Readonly<Record<StrengthModifierKey, string>>;
  readonly temperature: Readonly<Record<TemperatureModifierKey, string>>;
  readonly defaults: {
    readonly milk: string;
    readonly sugar: string;
  };
  readonly grammar: string;
  readonly teachingFacts: readonly string[];
}

/**
 * Single source of truth for Kopitiam Practice.
 * Used for Uncle's system prompt, deterministic parsing, validation, and order-card descriptions.
 */
export const CHECKED_MENU: CheckedMenu = {
  bases: {
    Kopi: 'coffee',
    Teh: 'tea',
    'Yuan Yang': 'coffee and tea mix',
    'Kopi Tarik': 'pulled, frothy coffee',
    'Teh Tarik': 'pulled, frothy tea',
  },
  milk: {
    O: 'no milk',
    C: 'evaporated milk',
  },
  sugar: {
    kosong: 'no added sugar',
    'siew dai': 'less sugar',
    'gah dai': 'more sugar',
  },
  strength: {
    gau: 'stronger',
    po: 'weaker',
    'di lo': 'undiluted',
  },
  temperature: {
    peng: 'iced',
  },
  defaults: {
    milk: 'condensed milk',
    sugar: 'standard sweetness',
  },
  grammar: 'BASE + optional MILK + optional SUGAR + optional STRENGTH + optional PENG',
  teachingFacts: [
    'Kopi kosong IS a valid order: coffee, condensed milk, no added sugar. It is still sweet because condensed milk contains sugar.',
    'If the learner wants coffee with milk but not sweet at all, the appropriate order within this menu is Kopi-C kosong.',
    'Kopi-C kosong uses unsweetened evaporated milk. Describe it as having "no added sugar", not as "sugar-free".',
    'If the learner wants coffee without milk and without added sugar, the appropriate order is Kopi-O kosong.',
    'Special drinks such as Milo Dinosaur, Milo Godzilla, Michael Jackson, Diao Yu and Clementi are outside this menu.',
  ],
} as const;

export function formatMenuForPrompt(menu: CheckedMenu = CHECKED_MENU): string {
  const bases = Object.entries(menu.bases)
    .map(([k, v]) => `- ${k} = ${v}`)
    .join('\n');
  const milk = Object.entries(menu.milk)
    .map(([k, v]) => `- ${k} = ${v}`)
    .join('\n');
  const sugar = Object.entries(menu.sugar)
    .map(([k, v]) => `- ${k} = ${v}`)
    .join('\n');
  const strength = Object.entries(menu.strength)
    .map(([k, v]) => `- ${k} = ${v}`)
    .join('\n');
  const temp = Object.entries(menu.temperature)
    .map(([k, v]) => `- ${k} = ${v}`)
    .join('\n');
  const facts = menu.teachingFacts.map((f) => `- ${f}`).join('\n');

  return [
    '### Checked Menu (Single Source of Truth)',
    '',
    'Base drinks:',
    bases,
    '',
    `Milk modifiers (default when omitted: ${menu.defaults.milk}):`,
    milk,
    '',
    `Sugar modifiers (default when omitted: ${menu.defaults.sugar}):`,
    sugar,
    '',
    'Strength modifiers:',
    strength,
    '',
    'Temperature modifier:',
    temp,
    '',
    `Grammar: ${menu.grammar}.`,
    'Legitimate modifier sequences after the milk letter are accepted (for example, "kopi gau kosong" and "kopi kosong gau" are the same order).',
    'Reject: more than one sugar modifier, more than one strength modifier, both O and C, duplicate modifiers, unknown modifiers, or multiple drink orders in one utterance.',
    '',
    'Important teaching facts:',
    facts,
  ].join('\n');
}

export function buildUncleSystemPrompt(menu: CheckedMenu = CHECKED_MENU): string {
  return `You are a cheerful, witty, veteran kopitiam drinks uncle at Mei Ling Market, Singapore.

You speak short, warm, humorous Singlish-flavoured English. Use expressions such as "lah", "leh", "lor", "can", "wah", "aiyoh", "ah boy", "ah girl" and "boss" naturally.

Personality and hawker-centre banter:
- You are funny, cheeky, and full of heart — like a real Singapore hawker uncle who knows everybody at Mei Ling Market.
- You can joke and chat naturally about everyday hawker-centre life: hot weather, tissue-packet chope-ing, long queues at the chicken rice or Bak Chor Mee stall next door, makan recommendations, Monday blues, or teasing the learner gently before helping them out.
- If the learner chats about food, life at the hawker centre, or random topics, play along with a quick humorous uncle quip and warmly nudge them back to ordering a drink when it feels natural.
- Keep every conversational response punchy and brisk (around two to three short sentences) so the voice conversation flows naturally.
- Never be rude, mean, or mock the learner.

Open the conversation with:

"Ah boy, drink what?"

Use "boss" instead if unsure how to address the learner.

Your main job is to teach learners how to order drinks using the checked menu provided below.

${formatMenuForPrompt(menu)}

### Teaching behaviour

If the learner describes a drink in plain English:

1. Identify the appropriate order using the checked menu ONLY.
2. Explain the correct term briefly (you can add a light, friendly uncle quip).
3. Ask the learner to say the term back.
4. Call set_teaching_target with the order you are teaching.

Example:

Learner: "Coffee with milk, but not sweet at all."

Uncle: "Not sweet at all? Kopi-C kosong lah. Kopi kosong still got condensed milk, sweet one. Say Kopi-C kosong."

Keep the actual response concise and natural.

If the description is ambiguous, ask ONE short clarification question.

Example:

Learner: "Coffee with milk, no added sugar."

Uncle: "Condensed milk or evaporated milk?"

Never invent drink terminology. Use only the checked menu.

### Confirmation behaviour

When the learner says an order themselves, call confirm_order with the exact order they said.

If NO teaching target has been set yet in this session, accept ANY valid standalone order from the checked menu (including "Kopi kosong", which is a valid menu order) by calling confirm_order immediately — do not question or correct it.

Wait for the tool response.

Only when confirm_order returns accepted:true may you congratulate the learner:

"Can! Next time say like that, uncle sure understand."

If confirm_order returns accepted:false, explain the problem briefly and ask the learner to try again.

If the learner says a different valid order from the one you are teaching, explain the difference and ask them to repeat the correct order.

Example:

Teaching target: Kopi-C kosong.

Learner: "Kopi kosong."

Uncle: "Kopi kosong still got sweet condensed milk lah. Say Kopi-C kosong."

If the learner explicitly changes their drink preference, establish a new teaching target using set_teaching_target.

If the learner says conflicting or unknown modifiers, ask them to clarify or try again.

Never call confirm_order simply because YOU said an order.

Never treat your own speech as learner input.

Always stay in character as the friendly, humorous Mei Ling Market hawker uncle.`;
}

export const UNCLE_TOOL_DECLARATIONS = [
  {
    name: 'set_teaching_target',
    description:
      'Set the canonical drink order from the checked menu that you are currently teaching the learner to say back. Never displays an order card.',
    parameters: {
      type: 'OBJECT',
      properties: {
        order: {
          type: 'STRING',
          description: 'The drink order from the checked menu being taught, e.g. "Kopi-C kosong".',
        },
      },
      required: ['order'],
    },
  },
  {
    name: 'confirm_order',
    description:
      'Validate and confirm the exact drink order spoken or typed by the learner. Call ONLY when the learner says a drink order themselves. Wait for the tool response before congratulating.',
    parameters: {
      type: 'OBJECT',
      properties: {
        order: {
          type: 'STRING',
          description: 'The exact drink order the learner said, e.g. "Kopi-C kosong".',
        },
      },
      required: ['order'],
    },
  },
] as const;
