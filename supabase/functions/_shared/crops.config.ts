// Variety card attributes per crop: keys and Ukrainian labels (CLAUDE.md Stage 4). The server sends the labels, so the
// client knows nothing crop-specific. A crop without an entry gets no variety card (its claims are shown as an answer).
// Plain constants only (no Node/Deno imports). Adding a crop = adding an entry here, no other code.

export interface CropAttribute {
  key: string;
  label: string;
}

export const cropAttributes: Record<string, readonly CropAttribute[]> = {
  sweet_cherry: [
    { key: 'ripening', label: 'Строк достигання' },
    { key: 'fruit', label: 'Плід' },
    { key: 's_alleles', label: 'S-алелі' },
    { key: 'pollinators', label: 'Запилювачі' },
    { key: 'cracking', label: 'Розтріскування' },
    { key: 'winter_hardiness', label: 'Зимостійкість' },
    { key: 'rootstocks', label: 'Підщепи' },
    { key: 'yield', label: 'Урожайність' },
  ],
};
