# Recette isolée de Linke Agent

## Périmètre et état initial

Le point de départ GitHub est `main` à `15bd7c0fa0e63255da5247dc871da2eccd750616`. Le dépôt local a été reconstruit à profondeur 1 depuis les objets GitHub avec vérification SHA-1 de chacun des 523 objets, commit signé inclus. Les branches et répertoires de travail préexistants sont inchangés.

Le fichier historique `render.yaml` vise `datasphere` et `datasphere-db`, avec déploiement automatique et branche implicite. Ces noms ne suffisent pas à identifier le service public. La CI écoute les push sur main et les PR vers main. Avant tout push, confirmer dans l’espace propriétaire l’URL exacte du service, son dépôt, sa branche, le SHA du déploiement actif, les règles de déploiement automatique, les Blueprints et les hooks. Arrêter si la branche de recette peut déclencher une livraison publique. Aucun push ni merge dans cette procédure locale.

Le Dockerfile utilise Node 22, npm ci, Next standalone, Prisma et un utilisateur non privilégié. Le point d’entrée est `./start.sh`. Le script vérifie la configuration, lance `prisma migrate deploy` au premier plan puis `exec node server.js` sur 0.0.0.0 et le PORT injecté (10000 par défaut). Le plan gratuit ne propose pas de commande de pré-déploiement. Voir [les étapes Render](https://render.com/docs/deploys). Laisser Docker Command vide. Un échec de migration empêche le démarrage. Aucun db push, reset ou marquage automatique des migrations en erreur.

Le chemin `/api/health` vérifie le secret de session, PostgreSQL, la migration éditoriale, l’absence de migration échouée non résolue et les colonnes attendues, dont `User.passwordHash`. Réponses minimales 200 ou 503. Le test d’IA et la connexion restent séparés. En cas d’erreur P2022, suivre le [diagnostic de connexion en lecture seule](diagnostic-connexion.md).

## Variables côté serveur

| Nom | Rôle |
|---|---|
| DATABASE_URL | PostgreSQL de recette uniquement. Vérifier l’identifiant de la base dans Render sans journaliser l’URL. |
| JWT_SECRET | Secret aléatoire de session distinct, au moins 32 caractères. L'ancien README et .env.example indiquaient DATASPHERE_AUTH_SECRET. Ce dernier reste le secours si JWT_SECRET est absent. Ne jamais copier les secrets du service public. |
| CRON_SECRET | Secret distinct généré. Aucun cron à activer. |
| SEKOUNA_USER_ID | Identifiant interne du compte de confiance, propriétaire de l’équipe concernée. Aucune voix personnelle si absent. |
| DSIG_TEAM_IDS | Liste explicite d’identifiants Team séparés par des virgules. Aucune Page DSIG si absente. |
| PORT, HOSTNAME, NODE_ENV | Le conteneur configure le port par défaut, l’écoute sur toutes les interfaces et le mode production. |
| OPENROUTER_API_KEY, OPENROUTER_MODEL | Exemple de fournisseur existant et sélection facultative de modèle. Employer une clé dédiée à la recette. |
| ZAI_API_KEY, GEMINI_API_KEY, GLM_API_KEY, GROQ_API_KEY | Autres fournisseurs existants, par priorité avant OpenRouter. Ne configurer que les fournisseurs autorisés à recevoir les extraits. Le SDK local reste désactivé en production. |
| ZAI_API_URL, GLM_API_URL, GEMINI_MODEL, GLM_MODEL, GROQ_MODEL | Surcharges facultatives du module existant. |
| NEXT_PUBLIC_APP_URL | Si renseignée, URL de recette uniquement. |

Aucun secret LinkedIn, Stripe, webhook, email ou messagerie requis. Ne configurer aucune collecte ni publication. Le fichier `render.recette.yaml` propose un service et une base gratuits séparés, déploiement automatique désactivé. Vérifier que les deux ressources seront nouvelles, disponibles sans frais et sans groupe d’environnement hérité avant d’appliquer quoi que ce soit. La configuration effective de production et le plan réel restent à contrôler.

## Recette locale sur une machine disposant de Docker

Depuis le dépôt, avec Node et Docker Compose disponibles, lancer `npm run qa:docker`. Aucun paquet npm local n’est nécessaire pour le lanceur. Il vérifie la configuration, utilise un projet local aléatoire avec des secrets éphémères, construit l’image, attend le health check, vérifie Prisma puis le scénario HTTP avant et après redémarrage. Il supprime uniquement les conteneurs et le volume temporaires de ce projet. Le premier échec interrompt le scénario et donne un code de sortie non nul. L’option `npm run qa:docker -- --check` valide seulement la configuration sans démarrer le moteur. Utiliser une copie propre pour rattacher le résultat au SHA affiché.

### Exécution détaillée avec conservation du volume

Partir d’une base de recette vide. Les commandes PowerShell suivantes créent un projet Compose unique. Elles n’utilisent aucune variable de production. Conserver la même session pour réutiliser les identifiants jusqu’à la fin du test.

```powershell
$env:COMPOSE_PROJECT_NAME = 'linkeqa' + [guid]::NewGuid().ToString('N').Substring(0,8)
$env:QA_DB_PASSWORD = node -p "require('crypto').randomBytes(32).toString('hex')"
$env:QA_SESSION = node -p "require('crypto').randomBytes(48).toString('hex')"
docker compose -f compose.recette.yaml config --quiet
docker compose -f compose.recette.yaml up --build --wait
docker compose -f compose.recette.yaml exec -T app node node_modules/prisma/build/index.js migrate status
Invoke-RestMethod http://127.0.0.1:18087/api/health
docker compose -f compose.recette.yaml exec -T app node smoke.mjs
docker compose -f compose.recette.yaml restart app
docker compose -f compose.recette.yaml up --wait
docker compose -f compose.recette.yaml exec -T app node smoke.mjs --persist
docker compose -f compose.recette.yaml down
```

Arrêter à la première erreur. Le volume de recette persiste après down. Le test initial attend une base vierge. Le service fixture simule le protocole GLM dans le réseau Compose, vérifie le contexte transmis et simule aussi une panne. Le test utilise de vrais appels HTTP, la connexion par mot de passe, les cookies, PostgreSQL 16 et les deux rôles délégués. Le contrôle de copie HTTP vérifie la chaîne validée. Le presse-papiers du navigateur se vérifie manuellement.

Avec Node 22.12+ et npm configuré, exécuter aussi `npm ci`, `npx prisma validate`, `npm test`, `npx tsc --noEmit`. Pour une installation de développement, ne définir DATABASE_URL que vers une base locale dédiée.

## Recette Render à effectuer

1. Confirmer l’espace propriétaire et les contrôles de branche ci-dessus. Après publication autorisée de la seule branche de travail, utiliser un nouveau Blueprint sur cette branche avec le chemin `render.recette.yaml`. Vérifier le [schéma des Blueprints](https://render.com/docs/blueprint-spec). Écarter toute proposition de modification d’un service existant ou de souscription payante.
2. Préparer quatre comptes fictifs par inscription sur la recette, sans clés d’intégrations externes. Utiliser des secrets de connexion aléatoires. En l’absence d’identifiants initiaux, laisser les deux variables d’identité vides ou mettre des identifiants inactifs jusqu’au provisionnement. Identifier les comptes depuis la session de chaque utilisateur. Un compte inscrit ne reçoit pas automatiquement une équipe.
3. Depuis la console SQL de la **nouvelle base vide de recette uniquement**, renseigner les identifiants internes des quatre comptes de test dans les paramètres ci-dessous. Le script crée les équipes sans modifier de plan ni de facturation. Ne pas exécuter ces commandes sur la production. En cas d’erreur, annuler la transaction.

```sql
BEGIN;
INSERT INTO "Team" ("id","name","ownerId","updatedAt") VALUES
('qa-a','Recette A','<compte-proprietaire>',now()),
('qa-b','Recette B','<autre-proprietaire>',now());
INSERT INTO "TeamMember" (id,"teamId","userId",role) VALUES
('qa-ma','qa-a','<compte-proprietaire>','owner'),
('qa-mb','qa-b','<autre-proprietaire>','owner'),
('qa-mw','qa-a','<compte-redacteur>','member'),
('qa-mv','qa-a','<compte-validateur>','admin');
COMMIT;
```

4. Définir SEKOUNA_USER_ID sur le premier propriétaire fictif et DSIG_TEAM_IDS sur les deux équipes de test. Vérifier la clé IA de recette et redéployer uniquement cette recette au SHA choisi. Relever URL, branche et commit du déploiement actif. Vérifier les 19 migrations terminées et le health check. Aucun besoin de shell Render pour la migration.
5. Connecté comme propriétaire, ouvrir Commentaires et choisir chaque voix. Dans Documents de référence, soumettre puis approuver des extraits fictifs distincts portant sur le même sujet. Laisser un troisième extrait en attente. Coller un sujet et son lien. Vérifier les citations exactes, l’absence de l’extrait en attente et des sources de l’autre voix. Vérifier aussi un thème sans source et une instruction contradictoire dans un commentaire. La recherche lexicale classe les documents approuvés dans le périmètre et transmet au plus quatre extraits. Le serveur vérifie les citations littérales. La correspondance sémantique de toutes les affirmations doit être relue.
6. Modifier, enregistrer, valider, copier puis coller dans un éditeur local. Pour DSIG, répéter avec le rédacteur puis le validateur. Le rédacteur ne valide pas, le validateur ne rédige pas. Vérifier les refus 403 sur POST /api/editorial avec une autre équipe ou une voix personnelle forcée. Contrôler AuditLog sans texte, adresse ou secret. Une version modifiée entre consultation et validation doit produire 409.
7. Dans Pipeline Prospects, ajouter une fiche ou importer un CSV UTF-8 de 200 lignes maximum avec provenance et confirmation d’autorisation. La priorité mesure la complétude, le domaine et le rôle. Comparer les messages et actions avant tout usage manuel. Les clés uniques sont l’email, l’URL LinkedIn normalisée et le couple nom-entreprise dans chaque espace et voix. La première provenance est conservée.

```csv
nom,entreprise,poste,email
Alice,Exemple,DSI,alice@example.invalid
Alice,Exemple,DSI,ALICE@example.invalid
```

8. Confirmer un ajout et un doublon. Vérifier que les données ne figurent pas dans l’autre équipe. Sur la route éditoriale, l’action `list` renvoie les commentaires et documents, `listLeads` renvoie uniquement les champs utilisés par le CRM. Vérifier que le retrait d’un membre invalide ses droits même avec son cookie existant.
9. Redémarrer seulement la recette, vérifier à nouveau santé, connexion, réponses et prospects. Sur la recette, retirer temporairement les clés IA et redéployer avec le même SHA. Attendre 503 sur génération et aucun nouveau brouillon. Remettre ensuite la configuration de recette. Ne jamais utiliser un compte ou des données réels pour ces essais.

## Retour arrière

Laisser la production inchangée. Arrêter la recette ou revenir à son dernier SHA validé avec les variables de cette même recette. Le nouveau schéma conserve les lignes personnelles historiques. Les lignes d’équipe ont un userId nul et un contrôle SQL exclusif. L’ancien client attend des userId obligatoires, donc ne pas supposer une rétrocompatibilité parfaite. Pour retrouver le schéma antérieur, restaurer la sauvegarde de recette prise avant migration dans une nouvelle base isolée et y reconnecter uniquement la recette avec le code correspondant. Pour une première recette sans sauvegarde, recréer une base de test vide et réinjecter les données fictives. Ne jamais réécrire les migrations historiques ni supprimer une base partagée.
