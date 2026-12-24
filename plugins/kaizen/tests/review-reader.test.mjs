// The one reader of a review's text (review-state.mjs verdictOf / findingsOf, 1.7.1): English and French, fail
// closed. The texts marked "real" are reviews Kaizen ≤ 1.7.0 misread or must keep approving: their wording is
// kept, the file names are dropped.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findingsOf, verdictOf } from '../scripts/review-state.mjs';

const read = (text) => {
  const f = findingsOf(text);
  return [verdictOf(text), f.critical, f.required];
};

test('real: French reviews that asked for changes were read as ready, 0 findings', () => {
  // A section "à corriger avant le merge", its item a bold numbered paragraph with bullets for details.
  assert.deepEqual(
    read(`**Verdict : changements demandés pour un seul point.**

## À corriger avant le merge

**1. Le total est faux après un remboursement** (fichier:12)
- **Où :** le calcul du panier.
- **Correctif :** arrondir à la fin.

## Suggestions
- Renommer la variable.
`),
    ['concerns', 0, 1],
  );
  assert.deepEqual(
    read(`**Verdict : une correction requise avant le merge, aucun point critique.**

## Critique
Aucun.

## Requis

**1. Le lien de la page pointe vers une ancienne source** (fichier:40)

Le lecteur arrive sur une page vide.
`),
    ['concerns', 0, 1],
  );
  // One bold paragraph, no list item.
  assert.deepEqual(
    read(`**Verdict : modifications demandées.**

## À corriger avant fusion

**Le texte de la page annonce un chiffre que la source ne donne pas.** La source parle de 2024, la page de 2025.

## Ce qui est bien fait
- Les tests.
`),
    ['concerns', 0, 1],
  );
  assert.equal(verdictOf('**Verdict : corrections demandées avant fusion.**'), 'concerns');
});

test('real: the interim message of a review that waits for its check is not a verdict', () => {
  for (const interim of [
    'Code read, but no verdict yet: the independent check of the sources is still running.',
    'Le code est relu, mais pas encore de verdict : la vérification indépendante des sources tourne toujours.',
    'La revue du commit `19317c7` tourne encore : je n\'ai pas son verdict. Je serai notifié à la fin.',
  ]) {
    assert.equal(verdictOf(interim), 'unread', interim);
  }
});

test('nothing recognised is unread, never ready', () => {
  for (const t of ['', '   \n', null, undefined, 'Done, see above.', 'Tout est corrigé et poussé.', '## Suggestions\n- a name', '**Verdict:** APPROVE | REQUEST CHANGES', '**Verdict:** pending', '### Verdict\n- [ ] **Approve** — Ready to merge\n- [ ] **Request changes** — Issues must be addressed']) {
    assert.equal(verdictOf(t), 'unread', JSON.stringify(t));
  }
});

// Real approving reviews of dojo (2026-12), shortened: the false blocks to avoid.
const APPROVING = {
  'none under each heading, verdict twice': `## Revue finale : la branche comparée à main

**Verdict : APPROVE**

**En bref :** les deux corrections sont justes. Il ne reste ni Critical ni Required.

### Ce que j'ai vérifié

1. **Ordre du build** : le rendu se fait avant la suppression.
   - Si la sortie est le dépôt : refusé.

### Critical
Aucun.

### Required
Aucun.

### Optional
- **Suppression interrompue (Windows surtout).** Elle peut échouer en cours de route.
  - Correctif : vider le contenu sauf le marqueur.

### Nits
- Le commentaire est périmé.

### Vérifications effectuées
- **Tests :** lancés, 11/11 au vert.
- **Non vérifié :** À contrôler avant le merge, faute de quoi le premier déploiement échouera.

APPROVE`,
  'the verdict inside a sentence, then alone': `Aucun problème bloquant ni important : **APPROVE**. Les tests passent (12/12).

## Points vérifiés

- **Largeur nulle** : le garde évite la division par zéro.

## Critique
Aucun.

## Important
Aucun.

## Suggestions

1. **Le chemin sans WebGL n'est pas couvert** (problème qui existait déjà).

**Verdict : APPROVE**`,
  'negated mentions after the verdict, numbered bold points that are not findings': `**Verdict : APPROVE.** Je n'ai trouvé aucun problème Critical ni Important.

## Critical
Aucun.

## Important
Aucun.

## Suggestion
- **Duplication :** les trois déclarations sont recopiées.

## Les points demandés

**1. Spécificité et cascade.**
- Aucune autre règle ne pose de fond sur ces éléments.

**2. Débordement à 390 px.**
- Aucun élément ne déborde.

APPROVE`,
  'the verdict in the title': `## Revue du commit : APPROVE

Le commit fait ce qu'il annonce. Je n'ai trouvé aucun problème Critique ni Important, seulement deux suggestions.

### Rotation
- **Centre** : exact.

### Critique
Aucun.

### Important
Aucun.

### Points positifs
- La correction traite la cause.`,
  'English template': `## Review Summary

**Verdict:** APPROVE

**Overview:** The change does what it says. No critical finding, nothing required.

### Critical Issues
- None

### Required Changes
None.

### Optional
- [File:3] a simpler name

### What's Done Well
- Clear tests`,
  'English, a changelog of fixes after the verdict': `**Verdict:** APPROVE. The changes requested in the previous pass are in.

### Critical Issues
No critical issues found.

### Required Changes
No required changes.`,
};
for (const [name, text] of Object.entries(APPROVING)) {
  test(`an approving review stays ready: ${name}`, () => assert.deepEqual(read(text), ['ready', 0, 0]));
}

test('real: a review that approves with Important points keeps them counted', () => {
  assert.deepEqual(
    read(`**Verdict : APPROVE.** Aucun problème Critique ni Important n'a été trouvé. Il reste deux points à vérifier.

### Critique
Aucun.

### Important
Aucun de certain. Deux risques que je n'ai pas pu exclure sans navigateur :

1. **Contraste sur écran large.** Le fond ne s'applique pas.
   - **Ce que je propose :** mesurer.

2. **Résolution qui baisse à tort.** Elle ne remonte jamais.

### Suggestions
- Un lissage.
`),
    ['ready', 0, 2],
  );
});

test('real: French template with REQUEST CHANGES, bold numbered items: the bullets under them are details', () => {
  assert.deepEqual(
    read(`**Verdict :** REQUEST CHANGES

### Critique

**1. Un message de commit est lu comme des commandes.**
- **Où :** le tokenizer.
- **Cause :** il ne connaît pas les here-documents.

### À corriger

**2. \`--tags\` exempte des pushes qui publient du code.**
- **Où :** la règle d'exemption.

### Optionnel

**3. Temps quadratique.**

### Détails mineurs
- un nom

Verdict: REQUEST CHANGES`),
    ['blocked', 1, 1],
  );
  const f = findingsOf('### Optionnel\n- a\n### Détails mineurs\n- b\n### Suggestions\n- c\n');
  assert.deepEqual([f.optional, f.nit], [2, 1]);
});

test('the verdict clause by clause: negation, conditions, what was done, the worst of several', () => {
  const v = (line) => verdictOf(`**Verdict : ${line}**`);
  for (const line of ['REQUEST CHANGES', 'Changes requested', 'needs changes', 'not approved', 'do not merge', 'changements demandés', 'des corrections sont nécessaires', 'une correction requise avant le merge, aucun point critique.', 'à corriger avant fusion', 'non approuvé', 'ne pas fusionner', 'bloqué', 'je demande des changements', 'une correction avant merge', 'NO-GO', 'Approve with changes', 'un point bloquant', 'corrections mineures demandées avant fusion.', 'approuvé sous réserve de corriger le total', 'APPROVE once the total is fixed', 'prêt à fusionner après correction du total', 'Approuvé. Mais une correction est requise avant la fusion.']) {
    assert.equal(v(line), 'concerns', line);
  }
  for (const line of ['APPROVE', 'Approved', 'APPROVE — no changes requested', 'approuvé', 'approuvée, aucun changement demandé', 'aucune correction requise', 'aucun point bloquant, prêt à fusionner', 'approuvé, les corrections demandées sont faites', 'rien à corriger, on peut fusionner', 'APPROVE. Two optional follow-ups can wait.', 'approuvé avec deux suggestions optionnelles', 'LGTM', 'OK pour fusion', 'GO', 'rien ne bloque la fusion', 'le changement demandé est fait, approuvé', 'Approve once CI is green', 'approuvé sans réserve']) {
    assert.equal(v(line), 'ready', line);
  }
  assert.equal(verdictOf('**Verdict:** APPROVE\n\ntext\n\n**Verdict:** REQUEST CHANGES'), 'concerns');
  assert.equal(verdictOf('### Verdict\n\nChangements demandés : le total est faux.'), 'concerns', 'the line under the heading');
  assert.equal(verdictOf('### Verdict\n- [x] **Approve** — Ready to merge\n- [ ] **Request changes** — Issues must be addressed'), 'ready', 'the ticked box');
  assert.equal(verdictOf('## Revue : changements demandés'), 'concerns', 'in the title');
});

// Phrasings the first review of 1.7.1 found read as ready, with others of the same families. Each is read alone and
// above empty sections: neither may be ready. Which of `concerns` and `unread` does not matter: both hold.
const HELD = {
  'refusals': ['I cannot approve this yet: the refund is applied twice.', "Can't approve this as is", 'Unable to approve', 'Approval denied', 'No approval yet', 'Approval withheld until the test is added', "Je n'approuve pas", 'Je ne peux pas approuver', "Ne peut être fusionné en l'état", 'Ne peut pas encore être approuvé', "Don't merge yet", 'Not mergeable', 'Disapproved', 'Désapprouvé', 'NACK', 'Rejected: the refund is applied twice', 'Refusé', 'Hold', 'Go / No-go: no-go', "En l'état, non", 'merge impossible'],
  'the forge spelling, and words not understood': ['REQUEST_CHANGES', '`REQUEST_CHANGES`', 'CHANGES_REQUESTED', 'REQUEST-CHANGES', 'REQUESTING CHANGES', 'Request for changes', 'DEMANDE DE CHANGEMENTS', 'Needs revision', 'One required change left', 'FAILED', '❌ Changes', 'see below'],
  'conditional approvals': ['Approve, subject to adding a test', 'APPROVE conditional on R1', 'Approve pending a test for the refund', 'APPROVE once the two required points are done', 'Approve if R1 is handled', 'Approve after fixing R1', 'Ready to merge after R1', 'I would approve this if the total were right', 'Approuvé sous condition', 'Approuvé avec réserves', 'Approuvé dès que R1 est corrigé', "Approuvé, à condition d'ajouter un test", 'Fusionnable moyennant une correction', 'Bon pour fusion une fois R1 traité', 'Approve? Not until the total is right', 'Approve with reservations'],
  'approvals that take something back': ['APPROVE, but the total must be fixed', 'APPROVE. However, R1 must be fixed.', 'APPROVE. Fix R1 before merging.', 'APPROVE. The total has to be corrected before merge.', 'Approuvé. Il faut corriger le total.', 'LGTM, except the total is wrong', 'Approuvé sauf le point 2', 'Approved in principle, the total has to be corrected', 'Almost ready to merge, one bug left', 'Presque prêt à fusionner', 'Approve with required changes', 'approve — needs another round'],
};
for (const [family, lines] of Object.entries(HELD)) {
  test(`never ready: ${family}`, () => {
    for (const line of lines) {
      for (const text of [`**Verdict:** ${line}`, `**Verdict : ${line}**\n\n### Critical Issues\n- None\n\n### Required\n- None`]) {
        assert.ok(['concerns', 'unread'].includes(verdictOf(text)), `${verdictOf(text)}: ${text}`);
      }
    }
  });
}

test('never ready: verdicts under other labels, or said in the text, above empty sections', () => {
  for (const line of ['My verdict is REQUEST CHANGES.', 'Mon verdict : changements demandés.', 'Verdict (round 2): REQUEST CHANGES', '**Verdict** REQUEST CHANGES', '| Verdict | REQUEST CHANGES |', '**Decision:** REQUEST CHANGES', '**Recommendation:** Request changes', 'Conclusion : je demande des changements.', 'I am requesting changes.', 'I cannot approve this change yet.', 'I recommend not merging until the test is fixed.', 'Still checking the migration, more to come.', '### Verdict\n\nThe change is sound.\n\nI request changes on the total.']) {
    assert.ok(['concerns', 'unread'].includes(verdictOf(`${line}\n\n### Critical Issues\n- None\n`)), line);
  }
  // Advice under those labels is no verdict.
  assert.equal(verdictOf('**Verdict:** APPROVE\n\n### Optional\n- a name\n\n**Recommendation:** add an index later.\n**Conclusion:** the code is clean.'), 'ready');
});

test('approvals that name changes, fixes and refusals stay ready', () => {
  for (const line of ['APPROVE — the previously requested changes are in', 'APPROVE with optional changes', 'APPROVE with minor suggestions', 'APPROVE — correctly rejects bad tokens', 'APPROVE — the rejected-token case is handled', 'APPROVE, no longer blocked', 'APPROVE — nothing blocked', 'APPROVE — I found nothing that must be fixed', 'APPROVE. No blockers, nothing to fix before merge.', 'APPROVE — no required change left', 'APPROVE — the 9 Required findings of pass 1 are fixed', 'APPROVE — after the fixes, everything holds', 'APPROVE: the change does not break the merge path', 'APPROVE. If you want, change the name later.', 'APPROVE. If CI is green, merge it.', 'Approuvé — les deux points requis sont corrigés', 'Approuvé : la correction demandée est en place', 'Approuvé. Mais rien de bloquant.', "Approuvé, aucune correction n'est requise", "Approuvé, je n'ai rien trouvé de bloquant", "Fusionnable en l'état", 'Safe to merge']) {
    assert.equal(verdictOf(`**Verdict:** ${line}\n\n### Critical Issues\n- None`), 'ready', line);
  }
  for (const none of ['_(none)_', '(none)', '*None.*', 'None at this time.', '✅ None', '- Aucun 🎉', '- None remaining.', "Aucun pour l'instant."]) {
    assert.deepEqual(read(`**Verdict:** APPROVE\n\n### Critical Issues\n${none}\n\n### Required\n${none}`), ['ready', 0, 0], none);
  }
});

test('the verdict under its heading, whatever the heading looks like', () => {
  for (const h of ['## Verdict', '## Overall verdict', '### Verdict (second pass)', '## 5. Verdict', '**Verdict**', '**Verdict :**', 'Verdict:']) {
    const v = (line) => verdictOf(`### Critical Issues\n- None\n\n${h}\n\n${line}\n`);
    assert.equal(v('**APPROVE** — all good.'), 'ready', h);
    assert.equal(v('Not ready to merge: the total is wrong.'), 'concerns', h);
  }
  assert.equal(verdictOf('**APPROVE** — ready to merge.\n\n### Critical Issues\n- None'), 'ready', 'alone on its line, with its reason');
});

test('an approval followed by something to do before the merge asks for changes', () => {
  for (const line of ['APPROVE. The off-by-one should be fixed before merge.', 'APPROVE. Add the missing test before merging.', 'APPROVE but please add a test before merging', 'APPROVE. Address R1 before merging.', 'APPROVE. Please fix R1.', 'APPROVE. The required finding below should be fixed.', 'APPROVE. One thing to do before merge: add a test.', 'Approuvé, mais il faut ajouter un test.', 'Approuvé. Le point 1 est à traiter avant la fusion.', 'Approuvé, mais le total devrait être corrigé avant la fusion.', 'Approuvé. Ajouter le test manquant avant la fusion.']) {
    assert.equal(verdictOf(`**Verdict:** ${line}\n\n### Critical Issues\n- None`), 'concerns', line);
  }
});

test('ordinary words of an approving second pass', () => {
  for (const line of ['APPROVE. All required changes are implemented.', 'APPROVE. The required findings are closed.', 'APPROVE. The requested changes look right.', 'APPROVE. Both critical issues are gone.', 'APPROVE. Pushes are blocked when the review is unread.', 'APPROVE. The missing test was added before merge.', 'APPROVE. Les corrections demandées sont toutes présentes.', 'APPROVE. Les deux points bloquants ont disparu.', 'APPROVE. Le point critique ne se reproduit plus.']) {
    assert.equal(verdictOf(`**Verdict:** ${line}\n\n### Critical Issues\n- None`), 'ready', line);
  }
  assert.equal(verdictOf('**Verdict:** APPROVE. The required findings are present below.'), 'concerns');
  for (const none of ['None found in this diff.', 'There are no critical issues.', 'No new critical issues.', 'No critical issues in this diff.', 'I did not find any critical issue.', 'Aucun nouveau problème.', "Il n'y a aucun problème critique.", 'Aucun point critique dans ce diff.', 'No critical issues remain.']) {
    assert.deepEqual(read(`**Verdict:** APPROVE\n\n### Critical Issues\n${none}\n\n### Required\n- ${none}\n`), ['ready', 0, 0], none);
  }
  for (const some of ['There are no tests for the refund.', 'No critical issue is raised when the token is wrong.', "Il n'y a aucun test.", 'No issues are logged in this branch of the code when it fails.']) {
    assert.deepEqual(read(`**Verdict:** APPROVE\n\n### Critical Issues\n${some}\n`), ['blocked', 1, 0], some);
  }
});

// Third review of 1.7.1: a negation, "optional" or "done" anywhere in the sentence cancelled what it asks for.
const held = (line) => {
  for (const text of [`**Verdict:** ${line}`, `**Verdict:** ${line}\n\n### Critical Issues\n- None`]) {
    assert.ok(['concerns', 'unread'].includes(verdictOf(text)), `${verdictOf(text)}: ${text}`);
  }
};
const ready = (line) => assert.equal(verdictOf(`**Verdict:** ${line}\n\n### Critical Issues\n- None`), 'ready', line);

test('never ready: a requested change said not to be done', () => {
  for (const line of ["aucune correction demandée n'a été faite.", 'no required fix was applied: the refund is still applied twice.', 'APPROVE. None of the requested changes were made.', "Approuvé. Aucune des corrections demandées n'est faite.", 'APPROVE. The requested changes were never applied.', "APPROVE. The requested changes weren't applied.", 'APPROVE. No required change was made.', "Approuvé. Aucune correction demandée n'a encore été faite.", 'APPROVE. No required fix for R1 was applied.', 'Approuvé. Aucune des corrections requises ne me semble faite.', 'APPROVE. None of the required fixes are in.', 'APPROVE. Critical issues: none of them is fixed.', 'APPROVE. Blockers: R1.']) held(line);
  for (const line of ['APPROVE. No required changes remain now that R1 is fixed.', 'APPROVE. No required findings in the code added by this branch.', 'APPROVE. No blocking issues are in this diff.', 'APPROVE. Critical issues: none.', 'APPROVE. Blockers: none.', 'APPROVE. Required findings: none.', 'Approuvé. Points critiques : aucun, points requis : 0.']) ready(line);
  // Said to be done or not needed, without a word of approval.
  for (const line of ['R1 no longer has to be fixed.', 'R1 is not a required fix.', 'Nothing must be fixed.', 'No blockers.']) held(line);
});

test('never ready: a negation that denies something else than the request', () => {
  for (const line of ['APPROVE. The case with no items must be handled before merge.', 'Approuvé. Le cas sans panier doit être corrigé avant la fusion.', 'APPROVE. Add a test for the case with no items before merging.', 'APPROVE. Fix the crash on zero items before merging.', 'Approuvé. Le cas sans panier est à corriger.', 'APPROVE. The order with no issue must be fixed.', 'APPROVE. The case with nothing must be handled.', 'APPROVE. Without tests R1 must be fixed.', 'APPROVE. Zero division must be handled before merge.', 'APPROVE. None values must be handled before merge.', 'APPROVE. Nothing selected must be handled.', 'APPROVE. No-op saves must be handled.', 'Approuvé. Un test de plus doit être ajouté.', 'Approuvé. De plus il faut corriger le total.','APPROVE. I could not fix R1 before merging.','APPROVE. The PR with no tests is blocked.', 'APPROVE. The case with no items is not ready.', 'LGTM, except the case with no items', 'Approuvé sauf le cas sans panier']) held(line);
  for (const line of ['APPROVE. Nothing must be fixed.', 'APPROVE. No finding must be fixed before merge.', 'Approuvé. Aucun point ne doit être corrigé.', 'APPROVE. R1 no longer has to be fixed.', 'APPROVE. There are no required changes.', 'APPROVE. The diff has no required changes.', 'APPROVE. No required changes in this pass.', 'APPROVE. I did not find any required change.', 'APPROVE. No reason not to merge.', 'Approuvé, aucune raison de ne pas fusionner', 'APPROVE, no caveats', 'Approuvé, il ne manque rien']) ready(line);
});

test('never ready: "optional" or "follow-up" beside an obligation', () => {
  for (const line of ['APPROVE. The optional parameter must be fixed.', 'APPROVE. R1 must be fixed before the follow-up.', 'APPROVE. R1 is to fix before the follow-up.', 'APPROVE. The optional parameter is a required fix.']) held(line);
  for (const line of ['APPROVE. Two optional points to fix later.', 'Approuvé. Un détail à corriger plus tard.']) ready(line);
});

test('never ready: a point that blocks, or something that stays blocked', () => {
  for (const line of ['Approuvé. R1 bloque la fusion.', 'APPROVE. It stays blocked.', 'APPROVE. R1 blocks the merge.', 'APPROVE. R2 still blocks.', 'Approuvé. Le point 2 bloque.', 'APPROVE. The missing test blocks the release.', 'Approuvé. La branche reste bloquée.', 'APPROVE. One blocking issue left.', 'APPROVE. One blocker left.']) held(line);
  for (const line of ['APPROVE. No blockers.', 'APPROVE. No blocking issues in this diff.', 'APPROVE. Two non-blocking issues to fix later.', 'APPROVE. The blocking issue of the first pass is fixed.','APPROVE. No finding blocks the merge.', 'APPROVE. R1 no longer blocks the merge.', 'APPROVE. R1 does not block the merge.', 'Approuvé. R1 ne bloque pas la fusion.', 'Approuvé. Aucun point ne bloque la fusion.', 'APPROVE. The gate blocks unreviewed pushes.']) ready(line);
});

test('never ready: an approval that is quoted, limited or denied', () => {
  for (const text of ['> APPROVE — said the previous reviewer.', '> APPROVE', '> **Verdict:** APPROVE', '## Verdict\n\n> APPROVE', 'Approved: the first commit only.', 'Approved: false']) {
    assert.ok(['concerns', 'unread'].includes(verdictOf(text)), `${verdictOf(text)}: ${text}`);
  }
  for (const line of ['Approved: the first commit only.', 'Approved: only the first commit', 'Approved only for the docs', 'Approved for only the docs', 'APPROVE. Only the first commit was reviewed.', 'Approuvé, le premier commit seulement', 'Approved: false', 'Partially approved', 'Approuvé partiellement', 'APPROVE. All done except R1.', 'LGTM, except the details page is broken', 'Approuvé sauf le détail du panier', 'LGTM, except suggestion 2 loses data', 'APPROVE. Only suggestion 2 is done.', 'APPROVE. Only the details page was reviewed.', 'Approved for the details only','non approuvable', 'approuvable sous réserve de R1', 'approuvable une fois R1 corrigé']) held(line);
  for (const line of ['APPROVE, only nits', 'APPROVE, nits only','APPROVE with only minor suggestions', 'APPROVE. Only optional suggestions below.', 'Approuvé, seulement deux suggestions', 'APPROVE. The change touches only the docs.', 'APPROVE — the false positive is fixed']) ready(line);
  assert.equal(verdictOf('> APPROVE — said the previous reviewer.\n\n**Verdict:** APPROVE'), 'ready', 'a quote beside the real verdict');
  assert.equal(verdictOf('## Verdict\n\n> APPROVE — last time\n\nREQUEST CHANGES'), 'concerns', 'the verdict under the quote');
  assert.equal(verdictOf('> **Verdict:** REQUEST CHANGES\n\n**Verdict:** APPROVE'), 'concerns', 'a quoted refusal still holds');
});

test('real: "approuvable" is an approval', () => {
  assert.equal(verdictOf("Verdict : approuvable. Je n'ai trouvé aucun point Critical ni Required."), 'ready');
  ready("approuvable. Je n'ai trouvé aucun point Critical ni Required.");
});

test('headings and labels that ask for changes under other names', () => {
  for (const h of ['Major', 'High', 'High priority', 'Should fix', 'Needs fixing', 'Must fix', 'À traiter', 'Points à traiter', 'Indispensable', 'À faire avant fusion', '🔴 Requis']) {
    assert.deepEqual(read(`### Critical Issues\n- None\n\n### ${h}\n- a finding`), ['concerns', 0, 1], h);
  }
  assert.deepEqual(read('Critical Issues:\n- rows are dropped\n\nVerdict: APPROVE'), ['blocked', 1, 0], 'a plain line as a heading');
  assert.deepEqual(read('### Critical Issues\nNone.\n\nHowever, all rows are dropped.'), ['blocked', 1, 0], 'an objection a paragraph further');
  assert.deepEqual(read('### Critical Issues\n• rows are dropped\n• and the total'), ['blocked', 2, 0]);
});

test('without a verdict line, findings decide, and empty sections approve nothing', () => {
  assert.equal(verdictOf('### Critique\nAucun.\n### Requis\nAucun.\n'), 'unread');
  for (const rest of ['The total must be fixed before merging.', "La branche n'est pas prête à être fusionnée.", '**Status:** Changes needed', '**Recommendation:** fix R1 before merging', '### Issues\n- the total is wrong', '### À reprendre\n- le total est faux', '## Conclusion\n\nNot ready to merge: the total is wrong.']) {
    assert.ok(['concerns', 'unread'].includes(verdictOf(`### Critical Issues\n- None\n\n${rest}`)), rest);
  }
  assert.equal(verdictOf('### Critique\nAucun.\n### Requis\n- le total perd un centime\n'), 'concerns');
  assert.equal(verdictOf('### Critique\n- le total perd un centime\n'), 'blocked');
});

test('findings: a paragraph, deeper headings, bold headings, labels; a negated mention is none', () => {
  const n = (text) => {
    const f = findingsOf(text);
    return [f.critical, f.required];
  };
  assert.deepEqual(n('## Required\nThe total loses a cent on refunds.\n\nIt was right before.\n'), [0, 1], 'one paragraph section, one finding');
  assert.deepEqual(n('## Critical\n### 1. The token is logged\n- where: the client\n### 2. The refund is applied twice\n## Required\nNone.\n'), [2, 0], 'deeper headings are the findings');
  assert.deepEqual(n('**Critique**\n- le jeton est journalisé\n\n**À corriger avant fusion :**\n- pas de test\n- pas de délai\n'), [1, 2], 'a bold line as a heading');
  assert.deepEqual(n('- **Critique :** le jeton est journalisé\n- **Requis :** pas de test\n'), [1, 1]);
  assert.deepEqual(n('**Critique :** aucun\n**Requis :** aucun point requis\n'), [0, 0]);
  assert.deepEqual(n('**[Required]** the total loses a cent\n'), [0, 1], 'a bracketed label without a colon');
  for (const none of ['Aucun point critique.', 'Aucun problème critique n\'a été trouvé.', 'Je n\'ai trouvé aucun problème critique.', 'Rien de bloquant.', 'Rien à signaler.', 'Pas de point bloquant.', 'No critical finding.', 'No critical or required issues found.', 'None found.', 'Aucun. Pas de perte de données, et les gates laissent passer en cas d\'erreur.', 'None — nothing blocks the merge.']) {
    assert.deepEqual(n(`### Critical\n${none}\n`), [0, 0], none);
  }
  for (const some of ['Aucun test ne couvre le remboursement.', 'No issue is raised when the token is wrong.', 'Nothing, except that the refund double-credits.', 'Aucun, mais le jeton est journalisé.', 'None — `escape()` is skipped on the search path']) {
    assert.deepEqual(n(`### Critical\n${some}\n`), [1, 0], some);
  }
  assert.deepEqual(n('### Correctifs de la passe précédente vérifiés\n- le total\n### Points demandés\n- la cascade\n### Important (non bloquant)\n- un nom\n'), [0, 0], 'headings that only look like required ones');
  assert.deepEqual(n('### Critical\nNone.\n\n**Verdict:** APPROVE\n'), [0, 0]);
  assert.deepEqual(n('### Required\n\n**Verdict:** APPROVE\n'), [0, 0], 'the verdict closing the review is no finding');
});

test('the reader keeps linear on a long text', () => {
  const long = `**Verdict : ${'aucun point critique, '.repeat(5000)}**\n### Critical\n${'none '.repeat(20000)}\n${'**1. x** '.repeat(5000)}\n`;
  const t0 = Date.now();
  verdictOf(long);
  for (const word of ['if ', 'approve if ', 'not to be ', 'fix a ', "ne n'", 'required a ', 'a_', 'pending ', 'changements a b ', 'no other ', 'ne ', 'only ', 'must no ', '> ']) {
    verdictOf(`Verdict: ${word.repeat(60000 / word.length)}`);
    verdictOf(`### Critical\n${word.repeat(60000 / word.length)}`);
  }
  verdictOf('#'.repeat(64000));
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
});
