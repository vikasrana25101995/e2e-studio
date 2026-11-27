// Trailing word in a target → ARIA role. Canonical words first, aliases after.
export const ROLE_WORDS = new Map<string, string>([
  ['button', 'button'],
  ['link', 'link'],
  ['textbox', 'textbox'],
  ['checkbox', 'checkbox'],
  ['radio', 'radio'],
  ['heading', 'heading'],
  ['tab', 'tab'],
  ['option', 'option'],
  ['combobox', 'combobox'],
  ['menuitem', 'menuitem'],
  ['img', 'img'],
  ['field', 'textbox'],
  ['input', 'textbox'],
  ['dropdown', 'combobox'],
  ['image', 'img'],
]);

export const ROLE_TO_WORD = new Map<string, string>();
for (const [word, role] of ROLE_WORDS) if (!ROLE_TO_WORD.has(role)) ROLE_TO_WORD.set(role, word);
