# CLAUDE.md

## Produit

Application de gestion de centre d'affaires. Outil interne dans un premier
temps (un seul centre), conçu pour pouvoir devenir un SaaS multi-centres sans
réécriture.

Deux populations d'utilisateurs :

- **staff** : équipe du centre (back-office complet)
- **client** : entreprises locataires (portail en libre-service)

Six domaines fonctionnels, tous présents dans l'arborescence dès le départ :
ressources, réservations, clients, contrats, facturation, courrier,
états des lieux.

## Stack

- Next.js 16 (App Router) + TypeScript
- Tailwind CSS
- MySQL 8.4 + Drizzle ORM (`mysql-core`, driver `mysql2`), configuré par le `.env` (ADR 042)
- better-auth, auto-hébergé, tables `auth_*` de la même base (ADR 042)
- Hébergement : VPS de production (Debian), nginx en frontal (ADR 051), image
  Docker de l'application (ADR 013) ; MySQL tourne dans le même `compose.yml`,
  **région EU obligatoire**. Pas de déploiement automatique depuis le 15/10/2026 :
  mise en ligne et migrations à la main (`infra/serveur/README.md`)
- Stockage fichiers : S3 européen — ou MinIO sur le VPS — (scans de courrier,
  photos d'états des lieux), configuré par `S3_*`

## Structure

```
src/
  app/
    (admin)/        back-office staff
    (portail)/      espace client
  modules/          code métier, un dossier par domaine
    ressources/
    reservations/
    clients/
    contrats/
    facturation/
    courrier/
    etats-des-lieux/
    crm/            connexion au CRM du centre : connecteurs (Dolibarr d'abord),
                    jeton, flux, journal (ADR 065), liens des fiches reçues et
                    registre des consommations (ADR 066) ; le format de chaque
                    échange reste dans le domaine de ses données ; `api/` : les
                    CRM en ligne que le site appelle (ADR 102)
  db/
    migrations/
  lib/              utilitaires transverses
docs/
  decisions/        un ADR par décision structurante
infra/
```

Le code est organisé **par domaine métier, pas par couche technique**. Chaque
module contient son schéma Drizzle, ses règles métier, ses actions serveur et
ses composants. Pas de dossier `components/` global.

## Décisions non négociables

Ne pas remettre en question sans écrire un nouvel ADR.

### 1. `tenant_id` sur toutes les tables métier

Même en mono-centre. Colonne `tenant_id` non nulle, valeur par défaut pointant
sur le tenant unique. MySQL n'a pas de Row Level Security (ADR 042) : les
**écritures** pour un autre centre sont refusées par des triggers générés sur
toute table portant `tenant_id` (`CA014`), et les **lectures portent leur
filtre `tenant_id`** dans le code — obligatoire avant d'ouvrir un second centre.

Raison : le passage en multi-centres est prévu. Ajouter la colonne aujourd'hui
coûte une heure, l'ajouter après deux ans de données coûte une migration à
risque sur toutes les tables.

### 2. Ressources polymorphes en une seule table

Une table `resources` avec un `resource_type` (salle, bureau, casier, véhicule,
boîte aux lettres, matériel — ADR 062) et une colonne `attributes` en JSONB
pour les champs spécifiques (kilométrage, numéro de casier, superficie).

**Jamais une table par type de ressource.** Le calendrier de disponibilité, les
réservations et la facturation sont communs à tous les types ; les dupliquer
par type multiplie le code par cinq pour rien.

### 3. Anti-double-réservation au niveau base

Triggers `BEFORE INSERT` et `BEFORE UPDATE` sur `bookings` (`src/db/regles/`) :
verrou de la ressource (`SELECT … FOR UPDATE`), puis refus de tout
chevauchement avec une réservation non annulée de la même ressource
(`CA000`).

Le trigger rend le chevauchement impossible quelles que soient les erreurs
applicatives ou la concurrence (le verrou de la ressource sérialise les
écritures). Ne jamais le remplacer par une vérification en code.

Bornes `[)` : une réservation qui finit à 10h00 et une qui commence à 10h00 ne
se chevauchent pas.

### 4. Tout en UTC en base, fuseau à l'affichage

Colonnes `datetime(3)` en UTC (connexion en `+00:00`). Les centres d'affaires peuvent être dans des fuseaux
différents et les horaires de réservation traversent les changements d'heure.

### 5. Montants en centimes, entiers

Jamais de flottant pour de l'argent. `integer` en centimes, devise stockée à
côté.

### 6. Pas de suppression physique

`deleted_at` sur les entités métier. Un contrat, une facture ou un état des
lieux doivent rester consultables après coup, y compris pour des raisons
légales.

## Facturation

Dans le périmètre depuis l'ADR 016 (cahier des charges DOMOTOP, vague 2).
Paiements par virement et prélèvement suivis à la main, sans prestataire. La
réforme française impose la réception de factures électroniques depuis
septembre 2026 et l'émission pour les TPE/PME au 1er septembre 2027.

Conséquence sur les choix dès maintenant : les factures sont stockées en
**données structurées**, pas en PDF généré. Le PDF est une vue, pas la source
de vérité. L'émission passera par une plateforme agréée, jamais par du code
maison.

**Dolibarr tient le commercial et la facturation (ADR 043, ADR 046).** Tiers,
devis, contrats, offres, services, tarifs, factures, règlements,
prélèvements, relances et export comptable sont dans Dolibarr ; le site garde
l'opérationnel et fait la passerelle, par une API à lui que le connecteur
Dolibarr appelle (`/api/dolibarr/*`, `docs/integrations/dolibarr.md`) :
devis vers Dolibarr (ADR 043), produits et tarifs depuis Dolibarr (ADR 049) ;
tiers et contrats depuis Dolibarr, consommations facturables vers Dolibarr
(seconde tranche, ADR 066 : des données transmises, jamais des factures).
Par choix du centre (Réglages > Connexion au CRM, ADR 073), le site crée lui-même
ses devis dans Dolibarr au lieu d'attendre que le connecteur vienne les chercher,
et, s'il le coche, les **factures brouillon** des consommations (ADR 101) : jamais
validées ni envoyées par le site, l'équipe les valide dans Dolibarr.
Jeton, flux et journal se règlent par centre dans Réglages > Connexion au CRM
(direction, ADR 065) ; toute route d'un CRM passe par `serveCrmCall`.
**Les autres CRM** (Axonaut, HubSpot, Odoo, Pipedrive, Salesforce, Sellsy, Zoho
CRM, ADR 102) n'appellent pas le site : c'est le site qui les appelle, avec la clé
réglée à l'écran, par le contrat commun de `src/modules/crm/api/commun.ts`. Mêmes
devis, mêmes factures **brouillon**, mêmes règles de réception que pour Dolibarr ;
ce que le CRM n'a pas (factures, contrats), le site ne l'invente pas.
Les droits de facturation ne sont accordés à aucun rôle et
le lot planifié est arrêté : **ne pas rouvrir d'écran ni de tâche qui facture
depuis le site**. Le code et les tables de facturation restent en sommeil.

## RGPD

Le module courrier manipule des documents sensibles (scans de courrier
d'entreprises domiciliées). Contraintes appliquées partout :

- Hébergement et stockage en région EU
- Durées de conservation définies par type de donnée
- Journal d'accès sur la consultation des scans de courrier
- Pas de données réelles en environnement de développement

## UX/UI

**La direction artistique est celle de Secutop**, dans
`.claude/skills/secutop-brand/SKILL.md`. Elle fait autorité sur la palette, la
typographie, les rayons, l'iconographie, l'imagerie et le ton. À lire avant de
produire le moindre écran ; en cas de contradiction avec ce qui suit, elle prime,
sauf sur la règle des polices auto-hébergées ci-dessous.

Rappel des points structurants, tous déjà appliqués dans `src/app/globals.css` :
`#1FABE3` et `#00487B` sur blanc et rien d'autre, Rubik partout, rayons généreux
(8px inputs, 12px boutons, 16px cartes, 24px grands conteneurs), icônes Lucide
outline de taille homogène, transitions 150–250ms en `ease-out`.

Socle de composants et cas non couverts par la charte : ADR 004. Règles de
travail quotidien :

### Non négociable

- **Accessibilité clavier.** Toute action réalisable à la souris l'est au
  clavier, dans un ordre de tabulation qui suit l'ordre visuel. Focus visible
  partout, y compris dans les dialogues. Jamais d'`outline-none` sans
  remplacement.
- **Jamais l'information par la couleur seule.** Un statut se lit par la couleur
  *et* par du texte ou une icône. Vaut en premier lieu pour les états de
  réservation et les erreurs de formulaire.
- **Les états de réservation sont portés par les bleus de marque**, jamais par un
  code vert/rouge : jetons `--statut-disponible`, `--statut-reserve`,
  `--statut-confirme`, `--statut-annule`, et `--statut-conflit` pour le seul cas
  anormal. Un créneau réservé n'est pas une erreur.
- **Contraste 4,5:1 minimum** sur le texte courant.
- **Tout libellé est visible.** Un `placeholder` n'est pas un label.
- **`prefers-reduced-motion` respecté.** L'animation sert à expliquer un
  changement d'état, jamais à décorer.

### Formulaires

- Champ = label associé + contrôle. Avec shadcn : `Field` + `FieldLabel`, pas
  l'ancien `FormItem`.
- Erreur annoncée aux lecteurs d'écran (`role="alert"` ou `aria-live`), placée
  près du champ concerné.
- En cas d'échec de soumission, un résumé des erreurs en haut du formulaire,
  focusable, avec un lien vers chaque champ invalide. Les erreurs en ligne sont
  conservées, pas remplacées.
- Toute soumission rend un état : chargement, puis succès ou échec.

### Tableaux et listes

- Vrai `<table>` sémantique pour des données tabulaires, jamais une grille de
  `div`.
- Enveloppe `overflow-x-auto` — le corps de page ne défile jamais
  horizontalement.
- Sélection multiple et actions groupées dès qu'une action se répète ligne par
  ligne.
- Un état vide dit quoi faire ensuite, il ne laisse pas un écran blanc.

### Back-office rangé par service vendu

Le menu a un rayon par produit (ADR 053) : Salles, Bureaux, Domiciliation,
Véhicule, Matériel, dans l'ordre de `src/modules/ressources/produits.ts`, chacun avec ses
seuls écrans (planning, parc, courrier, états des lieux) en adresses filtrées
`?type=` ou `?produit=`. En tête, « Aujourd'hui » (ADR 050). **Une seule
page « Demandes »** (ADR 048) : chaque rayon s'ouvre sur sa ligne « Demandes »,
filtrée sur son produit et comptée, « Tous les services » sur « Autres
demandes » ; la cloche de l'en-tête en dit le total et mène à chaque demande
(ADR 070). La page n'a pas de pastilles par produit : son titre dit le service
(« Demandes — Salles ») et « Voir toutes les demandes » mène à la vue
d'ensemble (ADR 082). Ce qui sert à tous les produits est sous « Tous les
services ». Ce qui se règle une fois est dans Réglages, une seule entrée en
bas du menu : un groupe par produit, puis « Prix et offres », « Horaires et
réservation », « Courriels et espace client » et « Le centre », avec une barre
de recherche en tête (ADR 082, ADR 100). Un réglage = une ligne de
`(admin)/reglages/sections.ts`, avec son `service`, une phrase courte et ses
`motsCles`. **Pas d'écran répété dans le menu** : pas de « Demandes » générale
ni de vue d'ensemble doublée — le lien « Voir toutes les demandes » de la page
y mène. Le menu est décrit dans `(admin)/menu.ts` et vérifié par
`menu.test.ts`. Le regroupement des types de ressource vit dans `produits.ts`,
jamais en base.

### Mise en page

- Back-office : dense, desktop-first, l'espace vertical est précieux. C'est le
  cas « dense quand il le faut » de la charte, pas une licence pour tasser.
- Portail client : mobile-first, vérifié à 375 px.
- Largeur de contenu lisible ~1200–1280 px, texte long 65–75 caractères.
- Échelle d'espacement 4 / 8 / 12 / 16 / 24 / 32 / 48 / 64. Aéré entre sections,
  compact à l'intérieur d'une section.
- Cibles de pointage : 24 px minimum sur le web, 44 px sur le portail au
  téléphone, 8 px d'écart entre deux cibles adjacentes.
- Réserver la place des contenus asynchrones — pas de saut de mise en page au
  chargement.

### Localisation

- `lang="fr"`, interface en français.
- Dates et montants au format français. Les dates sont converties du UTC vers le
  fuseau du centre à l'affichage, les montants des centimes vers l'euro. Jamais
  l'inverse en base (décisions 4 et 5).

### Ressources

- Polices via `next/font` uniquement. Jamais d'`@import` vers
  `fonts.googleapis.com`, **y compris la formulation CSS de la charte** : cela
  transmet l'IP de l'utilisateur à Google et contredit la contrainte
  d'hébergement EU.
- Pas de police monospace. Pour aligner montants et horaires en colonne, la
  classe `.tabular` (`font-variant-numeric: tabular-nums`) sur Rubik.
- Icônes Lucide en outline, stroke 1,5–2px, taille homogène dans un écran. Pas
  d'emoji dans l'UI produit.
- Pas de thème sombre : la charte n'en définit aucun.

### Outillage

Le plugin `ui-ux-pro-max` est installé et sert à sourcer une règle avant de
trancher :

```bash
python "$CLAUDE_PLUGIN_ROOT/.claude/skills/ui-ux-pro-max/scripts/search.py" \
  "<requête>" --domain ux          # règles UX et accessibilité
  "<requête>" --stack nextjs       # ou --stack shadcn
```

Les bases sont indexées sur du vocabulaire technique anglais : une requête
métier ne renvoie rien. Son mode `--design-system` produit des structures de
landing page et ne convient pas à ce produit — ne pas l'utiliser.

## Conventions

- Nommage base de données : `snake_case`, tables au pluriel
- Nommage TypeScript : `camelCase`, composants en `PascalCase`
- Identifiants : UUID v7 (ordonnés temporellement, meilleurs index que v4)
- Migrations : la structure est générée par drizzle-kit (`src/db/migrations/`,
  jamais éditée après application) ; les règles métier (triggers, routines)
  vivent dans `src/db/regles/`, idempotentes, rejouées par `npm run db:migrer`
- Une seule branche : `main`. On committe et on pousse sur `main` (décision du
  02/10/2026). Une branche temporaire, pour des agents en parallèle par exemple,
  est fusionnée puis supprimée avant de rendre la main
- Un ADR dans `docs/decisions/` à chaque décision structurante

## Commandes

```bash
npm run dev              # serveur de développement
docker compose up -d     # base MySQL locale
npx drizzle-kit generate # générer la migration de structure
npm run db:migrer        # appliquer structure + règles métier
npx tsc --noEmit         # vérification des types
npm run lint
```

## Ordre de construction

Une tranche = de la base à l'écran, déployée en production, utilisable. Jamais
« toutes les tables, puis toutes les API, puis tout le front ».

1. Ressources + calendrier + réservation en back-office
2. Clients + grilles tarifaires + contrats
3. Facturation récurrente
4. Portail client (réservation en ligne)
5. Courrier et domiciliation
6. États des lieux

## Attentes vis-à-vis de l'assistant

- Proposer le changement minimal qui résout le problème
- Signaler quand une demande contredit une décision ci-dessus plutôt que de
  l'appliquer silencieusement
- Écrire un test pour toute règle métier (disponibilité, tarif, prorata)
- Pas de dépendance nouvelle sans justification explicite
