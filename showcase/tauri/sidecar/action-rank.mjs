// Made by webcopies.mjs from Hydra web 581913597512 src/lib/agent/find-actions.ts. sha256 79eac70b2d1aae08ae4bd6d7167b89d034d16af7fa779012625454a3addcfe6b
const FIELD_WEIGHTS = { name: 2, words: 3, description: 1, args: 0.1, verbs: 0.5 }         ;
const SATURATION = 1.2;
const LENGTH_PENALTY = 0.5;
const WIDE_WEIGHT = 0.5;
export const WEAK_SHARE = 0.3;
const SKIPPED = new Set(
  ("a an the my to for of in on and or this that it is be with i me by at as from all please can you your we us our am are was were " +
    "do does did have has had will would could should so just hey okay ok hydra um uh im ive id ill thats").split(" "),
);
const VERB_WORDS                                   = {
  delete: "remove get rid of erase drop throw out not want need anymore",
  remove: "delete get rid of take off drop",
  create: "new make start set up",
  add: "new put",
  update: "change edit fix make rename",
  edit: "change fix make",
  set: "change make",
  list: "show see which",
  get: "show see how",
  search: "find look for",
  log: "had did",
  save: "keep",
  pause: "stop hold",
  resume: "start again back on",
  reset: "back normal original undo",
};
function stem(word        )         {
  let root = word;
  if (root.length > 4) root = root.replace(/ies$/, "y").replace(/(ss|sh|ch|x)es$/, "$1").replace(/([^s])s$/, "$1");
  if (root.length > 5) root = root.replace(/(ing|ed)$/, "").replace(/([bdgmnprt])\1$/, "$1");
  return root.length > 4 ? root.replace(/e$/, "") : root;
}
export function searchTerms(text        )           {
  const plain = text.toLowerCase().replace(/n[’']t\b/g, " not").replace(/[’'](s|re|ve|ll|d|m)\b/g, "").replace(/[’']/g, "");
  return (plain.match(/\p{L}+|\d{4,}/gu) ?? []).filter((word) => word.length > 1 && !SKIPPED.has(word)).map(stem);
}
function near(a        , b        )          {
  if (a.length < 4 || b.length < 4) return false;
  if (a.startsWith(b) || b.startsWith(a)) return true;
  if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return Math.max(a.length, b.length) - start - end <= 1;
}
export function indexActions(actions                           )              {
  const fields = actions.map((action) => [
    { terms: searchTerms(action.name.replaceAll("_", " ")), weight: FIELD_WEIGHTS.name },
    { terms: searchTerms(action.words), weight: FIELD_WEIGHTS.words },
    { terms: searchTerms(action.description), weight: FIELD_WEIGHTS.description },
    { terms: searchTerms(action.args), weight: FIELD_WEIGHTS.args },
    { terms: searchTerms(action.name.split("_").map((part) => VERB_WORDS[part] ?? "").join(" ")), weight: FIELD_WEIGHTS.verbs },
  ]);
  const averages = Object.keys(FIELD_WEIGHTS).map((_, field) => fields.reduce((sum, row) => sum + row[field] .terms.length, 0) / (actions.length || 1) || 1);
  const postings = new Map                                              ();
  fields.forEach((row, action) => {
    const amounts = new Map                ();
    row.forEach(({ terms, weight }, field) => {
      const share = weight / (1 - LENGTH_PENALTY + (LENGTH_PENALTY * terms.length) / averages[field] );
      for (const term of terms) amounts.set(term, (amounts.get(term) ?? 0) + share);
    });
    for (const [term, amount] of amounts) {
      const list = postings.get(term);
      if (list) list.push({ action, amount });
      else postings.set(term, [{ action, amount }]);
    }
  });
  const rarity = (count        ) => Math.log(1 + (actions.length - count + 0.5) / (count + 0.5));
  return (said, { limit = 8, may } = {}) => {
    const terms = [...new Set(searchTerms(said))];
    const best = terms.reduce((sum, term) => sum + rarity(postings.get(term)?.length ?? 0) * (SATURATION + 1), 0);
    const scores = new Map                ();
    const add = (term        , weight        ) => {
      const list = postings.get(term) ?? [];
      const worth = rarity(list.length) * (SATURATION + 1) * weight;
      for (const { action, amount } of list) scores.set(action, (scores.get(action) ?? 0) + (worth * amount) / (amount + SATURATION));
    };
    const ranked = () => [...scores]
      .map(([action, score]) => ({ name: actions[action] .name, score, share: score / (best || 1) }))
      .filter(({ name }) => !may || may(name))
      .sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : 1));
    for (const term of terms) add(term, 1);
    let found = ranked();
    if (found.length < limit || found[0] .share < WEAK_SHARE) {
      for (const term of terms) for (const known of postings.keys()) if (known !== term && near(term, known)) add(known, WIDE_WEIGHT);
      found = ranked();
    }
    return found.slice(0, limit);
  };
}
export function takeTurns(lists                                     , limit        )                {
  const picked = new Map                     ();
  for (let place = 0; picked.size < limit && lists.some((list) => place < list.length); place++) {
    for (const list of lists) {
      const found = list[place];
      if (found && !picked.has(found.name) && picked.size < limit) picked.set(found.name, found);
    }
  }
  return [...picked.values()];
}
