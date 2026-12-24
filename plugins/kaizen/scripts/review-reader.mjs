// Kaizen — the one reader of a review's text: its verdict and its findings, in English and in French (1.7.1).
// Serves the review hooks (reviews.json, friction), `kaizen evidence` and the reviewer evaluation.
//
// agent-skills' reviews follow a template (`Verdict: APPROVE | REQUEST CHANGES`, `### Critical Issues`, …), but
// they are written in the user's language and often drift from it. Two rules:
// - fail closed: a text where nothing is recognised is `unread`, never `ready`;
// - an approval stays an approval: "aucun point critique", "no required change" are not findings.
// Words are compared folded (lower case, no accent, no emphasis): JavaScript's `\b` only knows ASCII letters.

export const SEVERITIES = ['critical', 'required', 'optional', 'nit'];

const fold = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f*_`]/g, '')
    .replace(/[\u2019\u02bc]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

// --- "Nothing here" ----------------------------------------------------------------------------------------

// What a none-word may be said of. Anything else after it is a finding that starts with a none-word: "Aucun
// test ne couvre le remboursement", "Nothing, at any point, escapes name before the query".
const WHAT =
  '(?:problemes?|points?|defauts?|constats?|anomalies?|soucis?|remarques?|findings?|issues?|blockers?|changes?|changements?|corrections?|modifications?' +
  '|critiques?|critical|bloquante?s?|blocking|requis(?:es?)?|required|importante?s?|majeure?s?|obligatoires?|necessaires?|needed|demandee?s?|requested)';
const NONE = new RegExp(
  "^(?:(?:je n'ai|nous n'avons|on n'a|i|we) (?:trouve|releve|vu|found|see) )?" +
    '(?:none|n/a|neant|sans objet|—|-|0|aucune?|nothing(?: to (?:fix|report|change))?' +
    `|rien(?: a (?:signaler|corriger|changer))?|(?:je n'ai |nous n'avons )?rien(?: trouve| releve)?(?: de ${WHAT})?|nothing ${WHAT}` +
    `|(?:aucune?|pas de|no|zero|0) ${WHAT}(?: (?:(?:ni|nor|or|ou|et|and) )?${WHAT})*)` +
    "(?: (?:n'a ete |n'ont ete |was |were )?(?:found|identified|noted|trouvee?s?|relevee?s?|identifiee?s?))?(?: so far)?(?: a signaler)? ?\\.?$",
);
// A list item says "nothing" as a whole, or it is a finding: "None — nothing blocks the merge." still counts
// (fail closed, second review of 1.7.0).
const isNone = (text) => NONE.test(fold(text));

const CONTRAST = /\b(mais|but|except\w*|sauf|hormis|however|cependant|toutefois|though|only|seulement|unless|a part)\b/;
const CODE_REF = /`|\.\.\/|\b[\w/-]+\.[a-z]{1,4}\b/i;
// A paragraph is read by its first sentence ("Aucun. Pas de perte de données…"), or by its none-word when the
// explanation neither objects nor points at code.
function isNoneParagraph(text) {
  if (isNone(text) || isNone(text.split(/[.!](?:\s|$)/)[0])) return true;
  const m = /^\W*(?:none|nothing|aucune?|rien|neant)\s*[:;(—–]\s*(.+)$/i.exec(text.replace(/\*/g, ''));
  return Boolean(m) && !CONTRAST.test(fold(m[1])) && !CODE_REF.test(m[1]);
}

// --- Sections and labels -------------------------------------------------------------------------------------

const END = '(?= ?$| ?[:(/—–-])';
const NOT_BLOCKING = /\b(non[- ]?(bloquant|blocking)|not blocking|option|facultati)/;
const CRITICAL = new RegExp(`^(critical\\b|critiques?(${END}| (et|ou)\\b)|(problemes?|points?|defauts?|constats?|issues?|findings?) (critiques?|critical|bloquants?|blocking)\\b|(bloquants?|blockers?|blocking)\\b)`);
const REQUIRED = new RegExp(
  '^((required|requis(es?)?|importante?s?|must[- ]fix|obligatoires?|majeurs?)\\b' +
    `|a corriger(${END}| (avant|absolument|imperativement)\\b)|a (modifier|changer|traiter) avant\\b` +
    '|(problemes?|points?|defauts?|constats?|issues?|findings?) (importants?|requis|required|obligatoires?|majeurs?|a corriger)\\b' +
    `|(changements?|corrections?|modifications?|correctifs?) (requis(es?)?|obligatoires?|necessaires?|importante?s?|demandee?s?|a (faire|apporter))(${END}| avant\\b)` +
    '|changes (required|requested|needed)\\b|(to )?fix before\\b)',
);
const OPTIONAL = /^(optional|optionn\w*|suggestions?|facultati\w*|non[- ]?(bloquant|blocking)\w*)\b/;
const NIT = /^(nits?|(details?|points?) mineurs?|mineurs?)\b/;

function sectionOf(title) {
  const t = fold(title).replace(/^[^a-z]+/, '');
  if (CRITICAL.test(t)) return 'critical';
  if (REQUIRED.test(t)) return NOT_BLOCKING.test(t) ? 'optional' : 'required';
  if (OPTIONAL.test(t)) return 'optional';
  return NIT.test(t) ? 'nit' : null;
}

const SEVERITY_WORD = '(critical|critique|bloquant|blocker|required|requis(?:es?)?|optional|optionnel(?:le)?|nits?)';
// `**Critical:** …`, `- Requis — …`, `**[Critical]** …` (the brackets do without a separator).
const LABEL = new RegExp(`^(?:[-*]\\s+|\\d+[.)]\\s+)?\\**(?:\\[?${SEVERITY_WORD}\\]?\\**\\s*[:—–]|\\[${SEVERITY_WORD}\\]\\**)\\s*\\**\\s*(.*)$`, 'i');
const severityOf = (word) => (/^(crit|blo)/i.test(word) ? 'critical' : /^req/i.test(word) ? 'required' : /^opt/i.test(word) ? 'optional' : 'nit');
// A paragraph that opens on a bold number or reference: `**1. Title** (file:line)`, `**R2 — Title**`, `**[a.js:3]**`.
const BOLD_ITEM = /^\*\*\s*(?:\[[^\]]{1,120}\]|#?[A-Za-z]{0,2}\d{1,3}\s*[.):—–-])/;

// The findings of one section, from its blocks in order. The most structured form wins: bold numbered items (the
// bullets under them are their details), else deeper headings, else list items, else its first paragraph — a
// section of prose is one finding, whatever its length.
function findingsIn(section) {
  const { blocks, inline } = section;
  const real = (list) => list.filter((b) => !isNone(b.text)).map((b) => b.text);
  const upTo = (kind) => blocks.slice(0, blocks.findIndex((b) => b.kind === kind)).filter((b) => b.kind === 'item');
  const of = (kind) => blocks.filter((b) => b.kind === kind);
  if (!blocks.length) return inline && !isNoneParagraph(inline) ? [inline] : [];
  if (of('bold').length) return real([...upTo('bold'), ...of('bold')]);
  // "Aucun." and then a deeper heading: the section said there is nothing.
  const [first] = blocks;
  const empty = first.kind === 'text' ? isNoneParagraph(first.text) : first.kind === 'item' && isNone(first.text);
  if (of('heading').length && !empty) return real([...upTo('heading'), ...of('heading')]);
  if (of('item').length) return real(of('item'));
  return first.kind === 'text' && !empty ? [first.text] : [];
}

// { findings, recognised }: recognised = a Critical or Required section or label was read, empty or not.
function readFindings(text) {
  const findings = { critical: 0, required: 0, optional: 0, nit: 0, items: [] };
  let recognised = false;
  let section = null;
  let blank = true;
  const add = (severity, raw) => {
    findings[severity]++;
    findings.items.push({ severity, text: raw.replace(/\*\*/g, '').trim() });
  };
  const see = (severity) => {
    if (severity === 'critical' || severity === 'required') recognised = true;
  };
  const close = () => {
    if (section) for (const t of findingsIn(section)) add(section.severity, t);
    section = null;
  };
  const open = (severity, level, inline = '') => {
    close();
    see(severity);
    section = { severity, level, inline: inline.trim(), blocks: [] };
  };
  for (const raw of String(text ?? '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line || /^([-*_])(\s*\1){2,}$/.test(line)) {
      blank = true;
      continue;
    }
    const afterBlank = blank;
    blank = false;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const severity = verdictIn(line) === null ? sectionOf(heading[2]) : null;
      if (severity) open(severity, heading[1].length, /[:—–](.*)$/.exec(heading[2])?.[1]);
      else if (section && heading[1].length > section.level && verdictIn(line) === null) section.blocks.push({ kind: 'heading', text: heading[2] });
      else close();
      blank = true;
      continue;
    }
    if (verdictIn(line) !== null) {
      blank = true;
      continue;
    }
    const label = LABEL.exec(line);
    if (label) {
      const severity = severityOf(label[1] || label[2]);
      if (label[3]) {
        see(severity);
        if (!isNone(label[3])) add(severity, label[3]);
      } else open(severity, 7);
      continue;
    }
    // A short bold line used as a heading: `**À corriger avant fusion :**`.
    const bold = /^\*\*([^*]{1,60})\*\*\s*:?$/.exec(line);
    const severity = bold && !/^\W*\d/.test(bold[1]) ? sectionOf(bold[1].replace(/\s*:\s*$/, '')) : null;
    if (severity) {
      open(severity, 7);
      continue;
    }
    if (!section) continue;
    // Top-level list items only: a sub-bullet details its finding.
    const item = /^ ?(?:[-*]|\d+[.)])\s+(.*)$/.exec(raw);
    const last = section.blocks[section.blocks.length - 1];
    if (BOLD_ITEM.test(line)) section.blocks.push({ kind: 'bold', text: line });
    else if (item) section.blocks.push({ kind: 'item', text: item[1] });
    else if (!section.blocks.length) section.blocks.push({ kind: 'text', text: line });
    else if (last.kind === 'text' && !afterBlank) last.text += ` ${line}`;
  }
  close();
  return { findings, recognised };
}

// The findings of a review by severity: { critical, required, optional, nit, items: [{ severity, text }] }.
export const findingsOf = (text) => readFindings(text).findings;

// --- The verdict ---------------------------------------------------------------------------------------------

const APPROVED = 'approved?|approuvee?';
const CHANGES_ASKED = 'request changes|changes requested|(?:changements?|corrections?|modifications?) demandee?s?';
const VERDICT_LINE = /^[^a-z]*(?:(?:final|overall|review) )?verdict(?: (?:final|global|de (?:la )?revue))? ?[:—–-] ?(.+)$/;
const VERDICT_ALONE = new RegExp(`^[^a-z]*(${APPROVED}|${CHANGES_ASKED})[^a-z]*$`);
const VERDICT_IN_TITLE = new RegExp(`^#+ .*[:—–-] ?(${APPROVED}|${CHANGES_ASKED})[^a-z]*$`);

// The verdict's own words on a line that gives one, folded; null on any other line.
function verdictIn(line) {
  const t = fold(line);
  return (VERDICT_LINE.exec(t) || VERDICT_IN_TITLE.exec(t) || (sectionOf(line) ? null : VERDICT_ALONE.exec(t)))?.[1] ?? null;
}

const REFUSED = /\b(?:not|never|non|pas(?! d[e']))\b.{0,20}\b(?:approv|approuv|ready|merge|fusionn|pret|valid|ok\b)|\b(?:request(?:s|ed|ing)? changes|needs? (?:changes|work|fixes)|reject\w*|refus\w*|blocked|bloquee?s?|defavorable|ko|no-?go)\b/;
const TO_CHANGE = new RegExp(
  '\\b(?:changes? (?:are |is )?(?:requested|required|needed|necessary)' +
    "|(?:changements?|corrections?|modifications?|correctifs?|retouches?)(?: [\\w']+){0,3} (?:demandee?s?|requis(?:es?)?|necessaires?|attendue?s?|obligatoires?|a (?:faire|apporter))" +
    '|(?:points?|problemes?|defauts?|issues?|findings?) (?:requis|required|bloquante?s?|blocking|critiques?|critical)' +
    '|demande (?:des |une |quelques )?(?:changements?|corrections?|modifications?)|(?:changements?|corrections?|modifications?) avant' +
    '|a (?:corriger|revoir|reprendre)|must (?:be )?(?:fix|change|address)\\w*|(?:faut|to) (?:corriger|fix))\\b',
);
const FIX = '(?:correct|corrig|fix|chang|modif|address|resol)';
const CONDITION = new RegExp(`\\b(?:sous reserve|a condition|provided)\\b|\\bwith (?:\\w+ )?(?:changes|fixes)\\b|\\b(?:once|une fois|apres|after|if|si)\\b.*\\b${FIX}`);
const DONE = /\b(?:faite?s?|appliquee?s?|integree?s?|corrigee?s?|levee?s?|resolue?s?|traitee?s?|fixed|addressed|resolved|applied|done|in place)\b/;
const NEGATED = /\b(?:aucune?|pas d[e']|sans|rien|no|not any|nothing|without|zero|0|ni)\b/;
const WAITS = /\b(?:optionnel|facultati|optional|non[- ]?bloquant|non-?blocking|plus tard|later)/;
const APPROVES = /\b(?:approve[ds]?|approval|approuvee?s?|lgtm|fusionnable|mergeable|favorable|ready to (?:merge|ship)|good to (?:go|merge)|(?:can|may) be merged|prete?s? (?:a|pour)|peut (?:etre )?(?:fusionn|merg|parti|livr)\w*|(?:ok|bon|feu vert) pour|ok$|validee?s?$|go$|rien ne bloque|fusion possible)/;
const NOT_YET = /\b(?:en attente|pending|pas encore|not yet|a venir|en cours|still running|undecided|a determiner)\b/;
const PROVISIONAL = /\b(?:provis\w+|interim\w*)\b/;

// One sentence of a verdict, clause by clause: 'changes', 'approve' or null.
function sentenceVerdict(sentence) {
  let approves = false;
  for (const clause of sentence.split(/[,;:()]| [—–-] | (?:mais|but|et|and) /)) {
    if (CONDITION.test(clause)) return 'changes';
    const refused = REFUSED.exec(clause);
    if (refused && !/\b(?:rien|nothing|aucune?|no)\b/.test(clause.slice(0, refused.index))) return 'changes';
    const asked = TO_CHANGE.exec(clause);
    if (asked) {
      if (NEGATED.test(clause.slice(0, asked.index + asked[0].length))) {
        // "Aucune correction requise" approves; "aucun point critique" alone says nothing of the rest.
        if (!/criti/.test(asked[0])) approves = true;
      } else if (!WAITS.test(clause) && !(DONE.test(clause) && !/\b(?:pas|not|non)\b/.test(clause))) return 'changes';
    }
    if (APPROVES.test(clause)) approves = true;
  }
  return approves ? 'approve' : null;
}

// The first sentence that decides wins ("APPROVE. The changes requested last time are in."), unless a later one
// objects ("Approuvé. Mais une correction est requise.").
function clauseVerdict(text) {
  if (PROVISIONAL.test(text)) return 'pending';
  // The template itself, not filled in.
  if (text.includes('|') && sentenceVerdict(text.replace(/\|/g, ',')) === 'changes' && APPROVES.test(text)) return 'pending';
  let verdict = null;
  for (const s of text.split(/[.!?](?:\s+|$)/)) {
    if (!verdict) verdict = sentenceVerdict(s);
    else if (/^(?:mais|but|however|cependant|toutefois)\b/.test(s) && sentenceVerdict(s) === 'changes') return 'changes';
  }
  return verdict || (NOT_YET.test(text) ? 'pending' : null);
}

// The verdict the text gives in words: 'changes', 'approve', 'pending' (said not to be decided) or null. Several
// lines: the worst one.
export function statedVerdict(text) {
  const seen = new Set();
  let underHeading = false;
  for (const raw of String(text ?? '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const box = /^[-*]\s*\[( |x)\]\s*(.*)$/i.exec(line);
    if (box) {
      // agent-skills' checklist: only a ticked verdict is one.
      if (box[1] !== ' ' && (underHeading || VERDICT_ALONE.test(fold(box[2]).split(/ [—–-] /)[0]))) seen.add(clauseVerdict(fold(box[2])));
      continue;
    }
    if (/^#{1,6}\s/.test(line) && /^#+ [^a-z]*verdict(?: final)?[^a-z]*$/.test(fold(line))) {
      underHeading = true;
      continue;
    }
    const words = verdictIn(line) ?? (underHeading && !/^#/.test(line) ? fold(line) : null);
    if (words !== null) seen.add(clauseVerdict(words));
    // Mid-sentence, as 1.7.0 read it.
    else if (/\bverdict[^a-z]{0,8}(?:request changes|changes requested)/.test(fold(line))) seen.add('changes');
    underHeading = false;
  }
  return ['changes', 'pending', 'approve'].find((v) => seen.has(v)) || null;
}

// `blocked` (a Critical finding), `concerns` (changes asked), `ready`, or `unread`: nothing Kaizen recognises, or
// a verdict said to be still open.
export function verdictOf(text) {
  const { findings, recognised } = readFindings(text);
  if (findings.critical > 0) return 'blocked';
  const stated = statedVerdict(text);
  if (stated === 'changes') return 'concerns';
  if (stated === 'approve') return 'ready';
  if (stated === 'pending' || !recognised) return 'unread';
  return findings.required > 0 ? 'concerns' : 'ready';
}
