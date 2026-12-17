# DLA-08 — Sécurité du corpus documentaire

## Périmètre vérifié

Le module serveur `src/lib/rag-index.ts` indexe du texte en mémoire. Chaque instance est liée à une organisation. L'import, l'historique et la recherche refusent un identifiant différent avant toute consultation. Aucun accès réseau, chargement de fichier arbitraire, rendu HTML, appel LLM ou exécution d'outil. Les instances disparaissent au redémarrage.

Le texte est découpé en extraits de 900 points de code au maximum avec 80 points de recouvrement. Les citations donnent l'identifiant opaque de la source, la version, le SHA-256 du texte UTF-8 et l'intervalle de points de code, début inclus et fin exclue. Le score est la fraction de termes distincts de la requête présents dans l'extrait, sans distinction de casse ou d'accent. Il ne mesure pas la véracité. Seule la version courante est recherchée. Réimporter successivement le même texte conserve son numéro de version.

Chaque source accepte 32 versions, chaque corpus 100 sources et 2 Mio cumulés de texte brut. Un document est limité à 256 Kio. Ces plafonds ne mesurent pas la mémoire des structures JavaScript. Le nombre d'instances doit rester borné lors de l'intégration.

## Frontière de confiance

1. Authentifier la session et vérifier l'appartenance et les droits sur le corpus avant chaque opération. Choisir l'instance et les identifiants côté serveur. Un index suppose des droits de lecture homogènes sur toutes ses sources. Les documents à droits restreints nécessitent un filtrage supplémentaire avant classement.
2. N'accepter que du texte issu d'une extraction contrôlée, sans téléchargement automatique d'URL. Examiner les motifs d'injection signalés avant tout nouvel import. Le filtrage français et anglais est heuristique. Il peut rejeter des contenus légitimes et laisser passer des instructions obfusquées.
3. Tous les extraits portent `untrusted: true`. Les afficher échappés, séparés des instructions du système. Toute intégration générative devra désactiver les outils pendant la synthèse, empêcher l'accès aux secrets et vérifier chaque citation contre les sources autorisées avant validation humaine. Ne jamais journaliser requêtes ou extraits en clair.

## Preuves et limites

Le 17 décembre 2026, les cinq tests de `tests/unit/rag-index.test.ts` ont réussi sous Vitest local 1.6.1 et le contrôle TypeScript strict ciblé a réussi. Le test documentaire lit le fichier réel `docs/P0_RENDER_DATABASE_RECOVERY.md` (SHA-256 local `ec8875e190ebf4d7b14e8043b4e5b2ebd51a53990f6bcabb1fe7423e6f287730`), recherche les termes « migration metadata checksums » et vérifie le passage exact dans l'original. Les autres tests couvrent deux organisations, la gestion des versions, les limites et trois tentatives d'injection connues.

**BLOCKED pour la qualification de bout en bout.** Aucun stockage persistant ni schéma migré. Restent à prouver la révocation des droits, la suppression réglementaire, le cloisonnement des lignes et caches, les embeddings, la recherche hybride et la résistance aux injections d'un modèle réel. Vérifier la disponibilité de pgvector sur la base validée avant toute décision de stockage. Ne rien installer sur la base incompatible.
