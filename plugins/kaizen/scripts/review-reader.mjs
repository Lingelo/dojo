// Kaizen — the one reader of a review's text: its verdict and its findings, in English and in French (1.7.1).
// Serves the review hooks (reviews.json, friction), `kaizen evidence` and the reviewer evaluation.
//
// agent-skills' reviews follow a template (`Verdict: APPROVE | REQUEST CHANGES`, `### Critical Issues`, …), but
// they are written in the user's language and often drift from it. Two rules:
// - fail closed: `ready` takes an approval understood as a whole. A text where nothing is recognised, a verdict line
//   not understood, an approval beside a negation or a condition not understood are `unread`;
// - an approval stays an approval: "aucun point critique", "no required change" are not findings.
// Words are compared folded (lower case, no accent, no emphasis): JavaScript's `\b` only knows ASCII letters.

export const SEVERITIES = ['critical', 'required', 'optional', 'nit'];

const fold = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/([a-z0-9])_+(?=[a-z0-9])/gi, '$1 ') // REQUEST_CHANGES, as the forge writes it
    .replace(/[\u0300-\u036f*_`]/g, '')
    .replace(/[\u2019\u02bc]/g, "'")
    .toLowerCase()
    .replace(/\b(request|changes)-(changes|requested)\b/g, '$1 $2')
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
    "(?: (?:n'a ete |n'ont ete |was |were )?(?:found|identified|noted|remaining|left|trouvee?s?|relevee?s?|identifiee?s?))?(?: a signaler)?(?: so far| at this (?:time|point|stage)| for now| pour (?:le moment|l'instant)| a ce stade)?$",
);
// The same in a sentence: "There are no critical issues in this diff.", "Il n'y a aucun nouveau problème."
const NO_SUCH = new RegExp(
  "^(?:(?:there (?:are|is|were) |(?:i|we) (?:found|see) )?(?:no|none|nothing)|(?:there (?:are|is|were) not|(?:i|we) (?:did not|didn't|could not|do not|don't) (?:find|see|spot)) any" +
    "|(?:il n'y a |(?:je n'ai|nous n'avons|on n'a) (?:trouve |releve |vu )?)?(?:aucune?|pas (?:de|d')|rien(?: de)?))" +
    `(?: (?:new|other|further|remaining|security|nouve(?:au|lle|aux)|autres?))?(?: ${WHAT})*(?: de securite)?` +
    "(?: (?:was |were |have been |has been |remains?|n'a ete |n'ont ete )?(?:found|identified|noted|seen|left|remaining|trouvee?s?|relevee?s?|identifiee?s?|restante?s?)?)?" +
    '(?: (?:in|on|from|dans|sur|pour) (?:this|the|these|ce|cet|cette|ces|le|la) (?:first |second |previous |last |premiere |seconde )?(?:diff|changes?|branch|pr|patch|code|commit|pass|review|scope|revue|branche|passe|changement|lot))?$',
);
// A list item says "nothing" as a whole, or it is a finding: "None — nothing blocks the merge." still counts
// (fail closed, second review of 1.7.0).
// Dressed or not: `_(none)_`, `✅ None.`.
function isNone(text) {
  const t = fold(text).replace(/^[^a-z0-9—-]+(?=[a-z0-9])/, '').replace(/(?<=[a-z0-9])[^a-z0-9]+$/, '');
  return NONE.test(t) || NO_SUCH.test(t.replace(/ $/, ''));
}

const OBJECTS = /^(?:mais|but|however|cependant|toutefois|en revanche|except|sauf|though)\b/;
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
  '^((required|requis(es?)?|importante?s?|(must|should|needs?)[- ](be )?fix(ed|ing)?|obligatoires?|indispensables?|majeure?s?|major)\\b' +
    `|high(${END}| (priority|severity|risk|impact)\\b)|to fix${END}` +
    `|a (corriger|traiter)(${END}| (avant|absolument|imperativement)\\b)|a (modifier|changer|faire) avant\\b` +
    '|(problemes?|points?|defauts?|constats?|issues?|findings?) (importants?|requis|required|obligatoires?|majeurs?|major|a corriger|a traiter)\\b' +
    `|(changements?|corrections?|modifications?|correctifs?) (requis(es?)?|obligatoires?|necessaires?|importante?s?|demandee?s?|a (faire|apporter))(${END}| avant\\b)` +
    '|changes (required|requested|needed)\\b|(to )?fix before\\b)',
);
const OPTIONAL = /^(optional|optionn\w*|medium|moderate|suggestions?|facultati\w*|non[- ]?(bloquant|blocking)\w*)\b/;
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
// A plain line used as a heading: `Critical Issues:`, `Points requis :`.
const PLAIN_LABEL = /^(?:(?:critical|required|important|major|blocking)(?: (?:issues?|findings?|points?|problems?|changes))?|(?:problemes?|points?|corrections?|changements?|modifications?) (?:critiques?|bloquants?|requis(?:es?)?|importants?|a corriger|a traiter)|a corriger(?: avant (?:le |la )?(?:merge|fusion))?) ?:$/;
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
  // "None." and, a paragraph further, "However, …".
  return of('text').filter((b, i) => i > 0 || !empty).map((b) => b.text);
}

// The findings of a review by severity: { critical, required, optional, nit, items: [{ severity, text }] }.
export function findingsOf(text) {
  const findings = { critical: 0, required: 0, optional: 0, nit: 0, items: [] };
  let section = null;
  let blank = true;
  const add = (severity, raw) => {
    findings[severity]++;
    findings.items.push({ severity, text: raw.replace(/\*\*/g, '').trim() });
  };
  const close = () => {
    if (section) for (const t of findingsIn(section)) add(section.severity, t);
    section = null;
  };
  const open = (severity, level, inline = '') => {
    close();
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
      if (!label[3]) open(severity, 7);
      else if (!isNone(label[3])) add(severity, label[3]);
      continue;
    }
    // A short bold line used as a heading: `**À corriger avant fusion :**`.
    const bold = /^\*\*([^*]{1,60})\*\*\s*:?$/.exec(line) || (PLAIN_LABEL.test(fold(line)) ? [line, line] : null);
    const severity = bold && !/^\W*\d/.test(bold[1]) ? sectionOf(bold[1].replace(/\s*:\s*$/, '')) : null;
    if (severity) {
      open(severity, 7);
      continue;
    }
    if (!section) continue;
    // Top-level list items only: a sub-bullet details its finding.
    const item = /^ ?(?:[-*+•]|\d+[.)])\s+(.*)$/.exec(raw);
    const last = section.blocks[section.blocks.length - 1];
    if (BOLD_ITEM.test(line)) section.blocks.push({ kind: 'bold', text: line });
    else if (item) section.blocks.push({ kind: 'item', text: item[1] });
    else if (!section.blocks.length || (afterBlank && last.kind === 'text' && OBJECTS.test(fold(line)))) section.blocks.push({ kind: 'text', text: line });
    else if (last.kind === 'text' && !afterBlank) last.text += ` ${line}`;
  }
  close();
  return findings;
}

// --- The verdict ---------------------------------------------------------------------------------------------

const APPROVED = 'approved?|approuvee?';
const CHANGES_ASKED = 'request(?:ing)? changes|changes requested|(?:changements?|corrections?|modifications?) demandee?s?';
const WHOSE = '(?:(?:my|our|the|final|overall|review|code review|mon|notre|le) ){0,2}';
const ROUND = "(?: (?:final|global|de (?:la |ma |cette )?revue|of (?:the|this|my) review))?(?: ?\\([^)]{0,40}\\))?";
// "Verdict: …", "| Verdict | … |", "My verdict is REQUEST CHANGES", "**Verdict** REQUEST CHANGES".
const VERDICT_LINE = new RegExp(`^[^a-z]*${WHOSE}verdict${ROUND} ?(?:[:|—–-] ?|(?:is |est )?(?=(?:not |non )?(?:request|approv|changes|approuv|changement|correction|modification)))(.+)$`);
// Other labels carry a verdict only when their first words say one: "Recommendation: add an index" is advice.
const OTHER_LABEL = new RegExp(`^[^a-z]*${WHOSE}(?:decision|recommendation|recommandation|conclusion|avis|outcome|status|statut|assessment)${ROUND} ?[:|—–-] ?(.+)$`);
const VERDICT_ALONE = new RegExp(`^[^a-z]*(${APPROVED}|lgtm|${CHANGES_ASKED})[^a-z]*$`);
// "APPROVE — ready to merge." on its own line, outside a list.
const VERDICT_FIRST = new RegExp(`^(?![-+•] |\\d+[.)] )([^a-z#]*(?:${APPROVED}|lgtm|${CHANGES_ASKED})(?: ?[—–:,.] ?| - ).*)$`);
const VERDICT_IN_TITLE = new RegExp(`^#+ .*[:—–-] ?(${APPROVED}|${CHANGES_ASKED})[^a-z]*$`);
// A line that is only a verdict's label, whatever its dress: the next line is the verdict.
const VERDICT_HEADING = new RegExp(`^[^a-z]*${WHOSE}verdict${ROUND}[^a-z]*$`);
// Plain words that refuse, under those other labels.
const REFUSAL = new RegExp(
  `\\b(?:${CHANGES_ASKED}|demande (?:des|de) (?:changements|corrections|modifications)` +
    "|(?:do not|don't|cannot|can't|not) (?:merg|approv)\\w*|(?:ne|n'|ne peux|ne peut) ?(?:pas |etre |encore )*(?:merg|fusionn|approuv)\\w*|non approuve\\w*)\\b",
);

// The verdict's own words on a line that gives one, folded; null on any other line.
function verdictIn(line) {
  const t = fold(line);
  const words = (VERDICT_LINE.exec(t) || VERDICT_IN_TITLE.exec(t) || (sectionOf(line) ? null : VERDICT_ALONE.exec(t) || VERDICT_FIRST.exec(t)))?.[1];
  if (words) return words;
  const other = OTHER_LABEL.exec(t)?.[1];
  return other && (REFUSAL.test(other) || new RegExp(`^[^a-z]*(?:${APPROVED}|lgtm)\\b`).test(other)) ? other : null;
}

const FILLER = "(?:(?:yet|be|to|it|this|that|the|pas|encore|peu[tx]|etre|je|say|safe|ready|currently|still|really|vraiment) |l')";
const REFUSED = new RegExp(
  `(?:\\b(?:not|never|non|pas(?! d[e'])|cannot|unable|impossible|ne) (?:d'|de )?|n't |\\bn')${FILLER}{0,5}(?:approv|approuv|ready|merg|fusionn|pret|valid|ok\\b|ship|livr)` +
    '|^[^a-z]*(?:reject(?:ed)?|refusee?s?|hold|revise|blocked|(?:je )?bloquee?s?)\\b|^[^a-z]*(?:no|non|not yet|pas encore|denied|false|faux)[^a-z]*$' +
    // A point that blocks, the merge that something blocks. "The gate blocks unreviewed pushes" describes the change.
    '|\\b(?:[rc]\\d+|(?:points?|findings?|issues?|problemes?|defauts?|bugs?)(?: \\d+)?) (?:still |toujours )?(?:blocks?|bloque(?:nt)?)\\b' +
    '|\\b(?:blocks?|bloque(?:nt)?) (?:(?:the|this|la|le|cette) )?(?:merg|fusion|releas|approv|approb)|\\b(?:stays?|remains?|reste(?:nt)?) (?:blocked|bloquee?s?)\\b' +
    '|\\b(?:request(?:s|ing)? changes|needs? (?!no )(?:\\w+ )?(?:changes|work|fix(?:es|ing)?|revision|rework)|(?:merge|fusion|approval|approbation|pr|request|branche?|changes?|review|revue|still|toujours|est|is) (?:is |est )?(?:blocked|bloquee?s?)|defavorable|ko|no-?go|nack|disapprov\\w*|desapprouv\\w*|denied|withheld)\\b',
);
const ACT = '(?:add|address|handle|cover|fix|resolve|rework|split|remove|rename|update|correct|change)';
const TO_CHANGE = new RegExp(
  '\\b(?:changes? (?:are |is )?(?:requested|required|needed|necessary)|requested changes' +
    "|(?:changements?|corrections?|modifications?|correctifs?|retouches?)(?: [\\w']+){0,3} (?:demandee?s?|requis(?:es?)?|necessaires?|attendue?s?|obligatoires?|a (?:faire|apporter))" +
    '|(?:points?|problemes?|defauts?|issues?|findings?) (?:requis|required|bloquante?s?|blocking|critiques?|critical)' +
    '|(?:blocking|critical) (?:points?|problems?|issues?|findings?|bugs?)|blockers?' +
    '|required (?:\\w+ )?(?:fix(?:es)?|changes?|points?|findings?|corrections?|tests?)' +
    '|demande (?:des |de |une |quelques )?(?:changements?|corrections?|modifications?)|(?:changements?|corrections?|modifications?) avant' +
    '|a (?:corriger|revoir|reprendre|traiter|ajouter|modifier)|to fix' +
    `|(?:must|should|(?:has|have|needs?) to) (?:first )?(?:be )?${ACT}\\w*|please (?:first )?${ACT}\\b` +
    '|il faut (?!noter|savoir)\\w+|(?:doi(?:t|vent)|devrai(?:t|ent)|faudrait|pense[rz]) (?:a |etre )?(?:corrig|fix|trait|ajout|modif|chang|couvr)\\w*' +
    `|${ACT}\\b.{0,60}?(?: first$| before (?:the |you |a )?(?:merg|ship|releas)\\w*)|to do before` +
    '|(?:corrige|ajoute|traite|modifie)[rz] .{0,60}? avant (?:de |la |le )?(?:fusion|merg)\\w*)',
);
const FIX = /\b(?:correct|corrig|fix|chang|modif|address|resol)/;
const POINT = /\b(?:[rc]\d+|points?|findings?|required|requis\w*|issues?|problemes?|tests?|add\w*|ajout\w*|trait\w+|handled|done|fait\w*)\b/;
const DONE = /\b(?:faite?s?|appliquee?s?|integree?s?|corrigee?s?|levee?s?|resolue?s?|traitee?s?|verifiee?s?|ajoutee?s?|implementee?s?|couverte?s?|disparu\w*|correctes?|ne (?:se )?\w+ plus|fixed|addressed|resolved|applied|verified|added|implemented|closed|covered|gone|handled|correctly|no longer|pass(?:es|ed)?|looks? (?:right|good|correct)|done|made|landed|in place|en place|(?:is|are|were) (?:all |now |both )*in)\b/;
const MUST = /\b(?:must|should|(?:has|have|needs?) to|please|il faut|faudrait|doi(?:t|vent)|devrai(?:t|ent)|pense[rz])\b/;
// Said of a change, "present" is done; said of a finding, it is open.
const PRESENT = /\bpresente?s?\b/;
const NOT = /\b(?:pas|not|non|never|jamais|none|aucune?|nothing|rien)\b|n't\b/;
// A negation counts for what it governs, read from the text before it, never for the whole sentence: "The case with
// no items must be handled" asks for a change. It stands right before the word ("no required change", "nothing that
// must"), before the verb ("no longer blocks"), or opens the clause as its subject ("Aucun point ne doit …").
const MORE = `(?:(?:${WHAT}|new|other|further|remaining|more|left|else|any|find|found|see|reasons?|raisons?|nouve(?:au|lle|aux)|autres?|trouve|releve|vu|de|nor|or|ou)\\b|d')`;
const LEAD = "^[^a-z0-9]*(?:(?:but|so|also|mais|donc|there (?:is|are|was|were)|there's|il n'y a|i (?:see|found)|je ne vois|je n'ai trouve) )?";
const DIRECT = new RegExp(`\\b(?:no|not|nothing|without|zero|0|aucune?|pas|sans|rien|ni)(?: ${MORE}){0,6}( (?:that|which|qui)(?: ne)?)? ?$`);
const SUBJECT = new RegExp(`${LEAD}(?:(?:no|aucune?)(?: [a-z']+)?|nothing|rien|(?:none of|aucune? des)(?: the)?(?: [a-z']+)?)(?: ${MORE}){0,6}(?: ne| is| est| n'est)? ?$`);
const BEFORE_VERB = /(?:\b(?:no longer|not|never|ne)|n't) $/;
const NOTHING = new RegExp(`${LEAD}(?:no|nothing|without|zero|0|aucune?|pas d[e']|sans|rien)\\b`);
// Is the noun after `before` denied? ("no required change")
const deniesNoun = (before) => (DIRECT.test(before) && !BEFORE_VERB.test(before)) || SUBJECT.test(before);
// Is the verb after `before` denied? ("nothing must", "R1 no longer blocks", "nothing that must")
const deniesVerb = (before) => SUBJECT.test(before) || BEFORE_VERB.test(before) || Boolean(DIRECT.exec(before)?.[1]);
// Said of a denied request: "no required fix was applied", not "… remain now that R1 is fixed" nor "… are in this diff".
const SINCE = / (?:now that|since|because|as|that|which|car|puisque|maintenant que|qui) .*$/;
const NOT_DONE = new RegExp(`(?:^ |\\b(?:was|were|is|are|been|has|have|ete|est|sont|semble(?:nt)?)[ ](?:\\w+ )?)${DONE.source}(?! (?:this|the|ce|cette)\\b)`);
// "Critical issues: none": the label, then nothing.
const NONE_LISTED = /^(?:none|aucune?|neant|rien|zero|0)$/;
// What may wait, unless the same clause makes it an obligation.
const WAITS = /\b(?:optionnel|facultati|optional|non[- ]?bloquant|non-?blocking|plus tard|later|follow-?up|another pr|autre pr)/;
const OBLIGES = /\b(?:before|avant|requi|request|demand|(?<!non[- ]?)blo(?:ck|qu))/;
const APPROVES = /\b(?:approve[ds]?\b|approuv(?:ee?s?|ables?)\b|lgtm|fusionnable|mergeable|favorable|ready (?:to|for) (?:merg|ship)\w*|(?:good|safe) to (?:go|merge|ship)|(?:can|may) be merged|prete?s? (?:a|pour)\b|peut (?:etre )?(?:fusionn|merg|parti|livr)\w*|(?:ok|bon|feu vert) pour|ok$|validee?s?$|go$|rien (?:ne (?:bloque|s'oppose)|n'empeche)|fusion possible|a (?:merger|fusionner)\b)/;
// Before the approving word, any of these makes it something else than an approval, whatever it is.
const HEDGED = /\b(?:would|could|might|pourrait|serait|aurai[st]|almost|nearly|presque|peut-etre|maybe|perhaps|not|never|ne|pas|jamais|cannot|unable|impossible|before|avant|no|aucune?|sans|without|nothing|until|unless)\b|n't\b|\bn'/;
// Beside an approval, any of these takes something back.
const OBJECTION = /\b(?:needs?|lacks?|missing|manque\w*|il reste|remains? to|has to|have to)\b/;
// A restriction, wherever the verdict puts it: the approval is not of the whole. "Only" is one when it opens or ends a
// clause, or stands in the approving one ("touches only the docs" describes the change); "only two nits" is none.
const LIMITED = /\b(?:except|sauf|hormis|modulo|caveats?|in principle|sur le principe|not until|partially|partly|partiellement|en partie)\b|^[^a-z0-9]*(?:only|seulement|uniquement|seule?s?)\b|(?<!-)\b(?:only|seulement|uniquement)[^a-z0-9]*$/;
const ONLY = /(?<!-)\b(?:only|seulement|uniquement)\b(?! (?:if|when|once|after|si|quand|apres|une fois)\b)/;
const SMALL = '(?:(?:an?|one|two|three|few|some|une?|deux|trois|quelques|\\d+|minor|optional) ){0,3}(?:nits?|suggestions?|follow-?ups?|details?|remarques?|(?:optional|minor) \\w+s)';
const ONLY_SMALL = new RegExp(`\\b(?:only|seulement|uniquement|seule?s?) ${SMALL}\\b(?! \\d)|^[^a-z0-9]*${SMALL} (?:only|seulement|uniquement)[^a-z0-9]*$`);
const CONDITION = /\b(?:subject to|conditional\w*|conditionnel\w*|contingent|provided|assuming|sous reserve|sous conditions?|a condition|moyennant|pending|avec (?:des )?reserves?|with reservations?|(?:with|avec) (?!optional|suggested|no )(?:\w+ )?(?:changes|fixes|changements|corrections|modifications))\b/;
const WHEN = /\b(?:once|when|if|unless|until|une fois|des que|tant que|quand|lorsque|si)\b/;
const CI_GREEN = /\b(?:ci|pipeline|build|checks?|tests?)\b.{0,40}\b(?:green|pass\w*|verte?s?|succe\w*|ok|finish\w*)\b/;
const NOT_YET = /\b(?:en attente|pending|pas encore|not yet|a venir|en cours|still running|undecided|a determiner)\b/;
const PROVISIONAL = /\b(?:provis\w+|interim\w*)\b/;

// The condition a clause sets: 'changes' (it names work to do), 'unclear', or null. "Once CI is green" is none.
function conditionIn(clause, approving) {
  const near = (re) => {
    const m = re.exec(clause);
    return m && (approving || /^[^a-z]*(?:only |but |mais |seulement )?$/.test(clause.slice(0, m.index))) ? clause.slice(m.index) : null;
  };
  const strong = near(CONDITION);
  if (strong !== null && (approving || !strong.startsWith('pending'))) return CI_GREEN.test(strong) && !FIX.test(strong) ? null : 'changes';
  const when = near(WHEN);
  if (when !== null) {
    if (FIX.test(when)) return 'changes';
    if (CI_GREEN.test(when)) return null;
    if (POINT.test(when)) return 'changes';
    return approving ? 'unclear' : null;
  }
  // "After the fixes" looks back, "after fixing R1" ahead; "approved after corrections" may be either.
  const after = near(/\b(?:after|apres)\b/);
  if (after !== null && approving && /\b(?:[rc]\d+|points?)\b/.test(after)) return 'changes';
  if (after === null || !FIX.test(after) || (!approving && /^\w+ (?:the|these|those|les|ces|vos) /.test(after))) return null;
  return /^\w+ (?:the |these |les |ces )?(?:corrections|fixes|changes|changements|modifications)$/.test(after.trim()) ? 'unclear' : 'changes';
}

const WORST_FIRST = ['changes', 'pending', 'unclear', 'approve', 'unknown'];
const worst = (list) => WORST_FIRST.find((v) => list.includes(v)) || null;

// One sentence of a verdict, clause by clause: 'changes', 'unclear', 'approve' or null.
function sentenceVerdict(sentence) {
  const said = sentence.split(/[,;:()]| [—–-] | (?:mais|but|et|and) /).map((raw, i, clauses) => {
    const clause = raw.trim();
    const approval = APPROVES.exec(clause);
    const condition = conditionIn(clause, Boolean(approval));
    if (condition) return condition;
    const refused = REFUSED.exec(clause);
    if (refused && !deniesVerb(clause.slice(0, refused.index))) return 'changes';
    const asked = TO_CHANGE.exec(clause);
    let nothing = false;
    if (asked && asked[0] === clause && NONE_LISTED.test((clauses[i + 1] ?? '').trim())) return null;
    if (asked) {
      const before = clause.slice(0, asked.index);
      const rest = clause.slice(asked.index + asked[0].length);
      const around = before + rest;
      const must = MUST.exec(clause);
      if (must) {
        if (!deniesVerb(clause.slice(0, must.index))) return 'changes';
      } else if (deniesNoun(before)) {
        if (NOT_DONE.test(rest.replace(SINCE, ''))) return 'changes';
        // "Aucune correction requise" approves; "aucun point critique", "no blockers" alone say nothing of the rest.
        nothing = NOTHING.test(before) && !/criti|^block/.test(asked[0]);
      } else if (!WAITS.test(clause) || OBLIGES.test(clause)) {
        if (!(DONE.test(around) || (PRESENT.test(around) && !/finding|issue|point|probleme|defaut/.test(asked[0]))) || NOT.test(around)) return 'changes';
      }
    }
    const whole = clause.replace(ONLY_SMALL, '');
    const limited = LIMITED.exec(whole) || (approval && ONLY.exec(whole));
    if (limited && !deniesNoun(whole.slice(0, limited.index))) return 'unclear';
    const objection = OBJECTION.exec(clause);
    const objects =
      objection &&
      !deniesNoun(clause.slice(0, objection.index)) &&
      !/^ (?:no|nothing|zero|rien|aucune?|pas)\b/.test(clause.slice(objection.index + objection[0].length)) &&
      !DONE.test(clause) &&
      !WAITS.test(clause);
    if (!approval) return objects ? 'objects' : nothing ? 'approve' : null;
    if (/^rien/.test(approval[0])) return 'approve';
    const after = clause.slice(approval.index + approval[0].length);
    return objects || HEDGED.test(clause.slice(0, approval.index)) || /^ ?\?|^ (?:pas|no|non|denied)\b/.test(after) ? 'unclear' : 'approve';
  });
  // An objection alone decides nothing; beside an approval, the approval is no longer clear.
  return worst(said.includes('approve') && said.includes('objects') ? [...said, 'unclear'] : said);
}

// The first sentence that decides wins ("APPROVE. The changes requested last time are in."), unless a later one asks
// for changes ("Approuvé. Mais une correction est requise.") or takes something back ("APPROVE. Only the first commit.").
function clauseVerdict(text) {
  if (PROVISIONAL.test(text)) return 'pending';
  // The template itself, not filled in.
  if (/\bapprove\b.{0,6}\|.{0,6}\brequest changes\b/.test(text)) return 'pending';
  const said = text.split(/(?<=\?)\s+|[.!](?:\s+|$)/).map(sentenceVerdict).filter(Boolean);
  return worst(said) || (NOT_YET.test(text) ? 'pending' : 'unknown');
}

// The verdict the text gives in words: 'changes', 'pending' (said not to be decided), 'unclear' (an approval beside a
// negation or a condition not understood), 'approve', 'unknown' (a verdict line not understood), or null: no verdict
// line. Several lines: the worst one; one not understood beside one that is does not count.
export function statedVerdict(text) {
  const seen = [];
  let underHeading = false;
  for (const raw of String(text ?? '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const box = /^[-*]\s*\[( |x)\]\s*(.*)$/i.exec(line);
    if (box) {
      // agent-skills' checklist: only a ticked verdict is one.
      if (box[1] !== ' ' && (underHeading || VERDICT_ALONE.test(fold(box[2]).split(/ [—–-] /)[0]))) seen.push(clauseVerdict(fold(box[2])));
      continue;
    }
    if (VERDICT_HEADING.test(fold(line))) {
      underHeading = true;
      continue;
    }
    const words = verdictIn(line) ?? (underHeading && !/^#/.test(line) ? fold(line) : null);
    const said = words === null ? null : clauseVerdict(words);
    // A quoted approval is someone else's; a quoted refusal still holds.
    if (said === 'approve' && line.startsWith('>')) continue;
    if (said !== null) seen.push(said);
    // Mid-sentence, as 1.7.0 read it.
    else if (/\bverdict[^a-z]{0,8}(?:request changes|changes requested)/.test(fold(line))) seen.push('changes');
    underHeading = false;
  }
  return worst(seen);
}

// `blocked` (a Critical finding), `concerns` (changes asked, or a Required finding and no verdict understood), `ready` (an
// approval given in words) or `unread`: anything else.
export function verdictOf(text) {
  const findings = findingsOf(text);
  if (findings.critical > 0) return 'blocked';
  const stated = statedVerdict(text);
  if (stated === 'changes') return 'concerns';
  if (stated === 'approve') return 'ready';
  // No verdict, or one not understood: sections that say there is nothing are no approval.
  return stated !== 'pending' && findings.required > 0 ? 'concerns' : 'unread';
}
