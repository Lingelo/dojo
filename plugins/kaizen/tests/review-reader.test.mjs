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

test('without a verdict line the sections decide: Required findings ask for changes, empty ones approve', () => {
  assert.equal(verdictOf('### Critique\nAucun.\n### Requis\nAucun.\n'), 'ready');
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
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
});
