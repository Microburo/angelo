# Notes — spec de réécriture

État : validée · base : commit 36effac

## But

- Code Notes 100 % Angelo : même logique que `angelo_read` / `angelo_apply` (lire → opérations → diff réel), plus de monde accolé
- Mêmes usages côté designer : écrire une note sur une sélection, suivre l'avancement, répondre aux questions / plans / permissions, Undo, plusieurs agents
- Plus court, plus rapide, moins de contexte pour Claude
- Crédit conservé : une ligne « inspiré de Retoucher » (README + notice), plus de code repris

## Constat (inventaire)

- ≈ 3 300 lignes : panneau 1 500 (41 % de l'interface du plugin), bridge 740, outils MCP 300, plugin 390, guetteur 140, hooks 160, skill 70
- 21 outils `note_*` chargés à chaque session · 3 jamais cités par le skill (`note_say`, `note_focus`, `note_check_answer`) · doublons : `note_ask` / `note_plan`, `note_focus` / `focus` de `note_finish` / `finish` d'apply, `note_snapshot` / photos avant-après automatiques, `note_wait` / guetteur
- Les routes Notes contournent la file des appels et l'anti-doublon (`rid`) : un message ou une étape renvoyés après coupure sont enregistrés deux fois
- Mécanismes en double : 3 clients HTTP (MCP, guetteur, hooks), 2 attentes de réponse, 2 logiques de fin de note, 2 chemins d'export d'image, un chemin texte parallèle (`note_text`) à côté d'`angelo_apply`
- Options portées mais jamais exploitées : références Mobbin (aucun code), `intent` (toujours « change »), image de la sélection (jamais remplie)
- Non testé : guetteur, création / suppression depuis le panneau, images, styles de texte, repères, mentions

## Ce qui change

### 1. Outils : 21 → 2

- `note_get` — liste ou une note (`id`, `status`, `comments`, `wait` en secours du guetteur) · réponse en lignes compactes versionnées `angelo-notes/1`, comme une lecture Angelo
- `note_apply` — une note, une liste d'opérations, une réponse : `claim`, `split:n`, `step`, `say`, `ask` (texte, ou 1–4 questions à choix avec attente de la réponse), `plan`, `rewrite`, `finish`
- Prendre une note (`claim`) rend directement la lecture Angelo de sa cible, enregistrée pour l'agent → Claude écrit tout de suite avec `angelo_apply`, sans lecture séparée
- `focus` disparaît : les calques à montrer = ceux que les écritures liées à la note ont réellement changés (le diff les connaît)
- Photo avant / après : automatiques (prise de note, fin), plus d'outil
- Skills et modèles proposés dans le panneau : publiés par le guetteur à son démarrage, plus d'outil
- Undo : uniquement via `note:` sur `angelo_apply` / `local_figma_use` (déjà le cas) · `note_undo_patch` supprimé
- Styles de texte (`note_text`) et liste des polices (`note_fonts`) → `angelo_apply` (ce qui manque : taille relative, sous-chaîne, « dans ce cadre ») et `angelo_status fonts:"…"`

### 2. Bridge

- Toutes les écritures Notes passent par le même anti-doublon que `/rpc` : une étape ou un message renvoyé n'est jamais compté deux fois
- Une seule attente générique (notes, permissions, questions) au lieu de trois
- Stockage : un fichier par note au lieu d'un `notes.json` réécrit en entier à chaque changement · migration automatique au 1er démarrage, ancien fichier gardé
- Un seul client HTTP partagé par MCP, guetteur et hooks

### 3. Plugin

- `notes.ts` découpé : repères, mentions, contexte fichier · export d'image = le chemin d'`H.shot`, un seul
- Panneau sorti de l'HTML : modules TypeScript compilés avec le reste (typecheck, découpage par bloc), CSS regroupée · même parcours visuel, même gabarit
- Échanges panneau ↔ bridge : le même mécanisme requête / réponse que la barre

### 4. Guetteur, hooks, skill

- Guetteur : même rôle (une ligne par note sous Monitor), réécrit sur le client partagé · la lecture de la cible vient de `claim`
- Hooks : même comportement (silencieux hors note en cours), liste des outils autorisés mise à jour
- Skill `angelo-notes` réécrit pour 2 outils, plus court

## Ce qui disparaît

- Références Mobbin, `intent`, image de la sélection dans la note
- Les 19 outils remplacés · le paramètre `focus` d'apply / exec

## Critères de réussite (mesurés avant / après)

- Contexte : descriptions des outils Notes ≤ 30 % de l'actuel (mesure en tokens au début de la phase 1)
- Note prise → 1re écriture possible : un appel au lieu de trois (prise, lecture, export)
- Code Notes ≤ 2 000 lignes (≈ 3 300 aujourd'hui), panneau compris
- `npm run verify` vert, tests Notes actuels adaptés + nouveaux : guetteur, création / suppression depuis le panneau, images, anti-doublon des routes Notes, styles de texte via apply, migration du stockage
- Test réel Philippe dans Figma : note → Claude modifie → fin → Undo · question · plan · permission · note partagée entre 2 agents

## Phases (≈ 2,5 à 3 jours)

1. Socle bridge : client partagé, attente unique, anti-doublon, stockage par note + migration — 0,5 j
2. Outils `note_get` / `note_apply`, texte dans `angelo_apply`, skill — 0,75 j
3. Guetteur et hooks sur le socle — 0,25 j
4. Plugin découpé, export unifié — 0,25 j
5. Panneau en modules — 0,75 j
6. Test réel, docs, notice — 0,25 j

Chaque phase : verify vert avant la suivante, commit par phase sur « CP ».

## Décisions (Philippe, 17/11/2026)

1. 2 outils : `note_get` + `note_apply` à opérations
2. Options mortes supprimées : Mobbin, intent, image de sélection
3. Panneau : parcours visuel identique, seul le code change
4. Styles de texte fusionnés dans `angelo_apply` / `angelo_status`
