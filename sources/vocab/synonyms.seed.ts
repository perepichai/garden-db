// Shared synonym seed (lexical equivalences only, no agronomic claims).
// Variants are matched case-insensitively. Extend freely: this is data, not logic.
// Candidates found in the data are listed in the quality report for review.

export type EntityType = 'variety' | 'rootstock' | 'product' | 'term';
export interface SynonymSeed {
  entity_type: EntityType;
  canonical: string;
  variants: string[];
  crop?: string;
}

export const synonymsSeed: SynonymSeed[] = [
  // varieties (sweet cherry)
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Summit', variants: ['summit', 'саммит', 'самміт', 'самит'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Lapins', variants: ['lapins', 'лапинс', 'лапінс'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Sweetheart', variants: ['sweetheart', 'sweet heart', 'свитхарт', 'свит харт'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Staccato', variants: ['staccato', 'стаккато'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Folfer', variants: ['folfer', 'фолфер'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Kordia', variants: ['kordia', 'кордия', 'кордія'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Regina', variants: ['regina', 'регина', 'регіна'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Rita', variants: ['rita', 'рита', 'ріта'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Sweet Stephany', variants: ['sweet stephany', 'свит стефани', 'світ стефані'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Techlovan', variants: ['techlovan', 'техлован', 'techlavan', 'техлаван'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Frisco', variants: ['frisco', 'фриско'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Early Star', variants: ['early star', 'эрли стар'] },
  // Owner decision: "Great Star" is an auto-caption form of Grace Star (transcripts only; fragment t38
  // has the spoken «Грей Стар»; no separate Great Star variety appears anywhere). text_original stays unchanged.
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Grace Star', variants: ['grace star', 'грейс стар', 'great star', 'грейт стар', 'грей стар'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Nimba', variants: ['nimba', 'нимба'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Octavia', variants: ['octavia', 'октавия'] },
  { entity_type: 'variety', crop: 'sweet_cherry', canonical: 'Red Pacific', variants: ['red pacific', 'ред пасифик'] },
  // rootstocks
  // NOTE: "ВСЛ 2.2" was listed as a ВСЛ-2 spelling in the original brief, but the handbook says ВСЛ-2.2 is a
  // separate selected rootstock, so it lives in its own group (below). Merging would mix two rootstocks.
  { entity_type: 'rootstock', canonical: 'ВСЛ-2', variants: ['всл-2', 'всл2', 'всл 2', 'vsl-2', 'vsl2', 'vsl 2'] },
  { entity_type: 'rootstock', canonical: 'ВСЛ-2.2', variants: ['всл-2.2', 'всл 2.2', 'всл2.2', 'vsl-2.2', 'vsl 2.2'] },
  { entity_type: 'rootstock', canonical: 'Colt', variants: ['colt', 'колт', 'кольт'] },
  // Owner decision: ВСВ-1 is a separate PLUM rootstock (handbook; video "слива UFO на ВСВ-1"), not a typo of ВСЛ-1/2.
  { entity_type: 'rootstock', crop: 'plum', canonical: 'ВСВ-1', variants: ['всв-1', 'всв 1', 'всв 1 1'] },
  { entity_type: 'rootstock', canonical: 'SMS-280', variants: ['sms-280', 'sms 280', 'sms280', 'смс-280'] },
  // training systems / techniques (terms)
  { entity_type: 'term', canonical: 'UFO', variants: ['ufo', 'уфо'] },
  { entity_type: 'term', canonical: 'KGB', variants: ['kgb', 'кгб'] },
  { entity_type: 'term', canonical: 'кербовка', variants: ['кербовка', 'кирбовка', 'кербування', 'кербовки'] },
  // owner: веретено = стройное веретено; «мульти-веретено» is a different training system (not merged)
  { entity_type: 'term', canonical: 'веретено', variants: ['веретено', 'стройное веретено', 'струнке веретено'] },
  { entity_type: 'term', canonical: 'растрескивание', variants: ['растрескивание', 'растрескивание плодов', 'розтріскування', 'розтріскування плодів'] },
  // fertilizer / products
  { entity_type: 'product', canonical: 'калий', variants: ['калий', 'калій', 'k2o', 'сульфат калия', 'сульфат калію'] },
  { entity_type: 'product', canonical: 'Промалин', variants: ['промалин', 'promalin', 'промалін'] },
  { entity_type: 'product', canonical: 'Топсин М', variants: ['топсин', 'топсин м', 'топсин-м'] },
];
