# DLA-08B — Corpus RAG privé persistant

**Brouillon : pas de déploiement, pas de migration Render.** Migration additive, à qualifier uniquement dans PostgreSQL isolé. Le stockage est personnel (session utilisateur) et non un corpus partagé d'équipe. Une table nouvelle contient une ligne par utilisateur, la suite ordonnée de révisions et un compteur CAS. Aucun enregistrement existant n'est modifié par la migration. Suppression du compte : cascade uniquement sur ce nouveau corpus.

API serveur POST /api/rag, Content-Type application/json :
- action ingest : sourceId, text
- action search : query, limit facultative
- action history : sourceId

Le scope est extrait exclusivement de la session signée. Aucun userId/teamId envoyé par le client n'est accepté. Les recherches réhydratent l'index depuis le stockage et ne partagent aucun cache. Le CAS rejoue la validation après une modification concurrente et échoue en 409 après quatre courses. Source, versions, empreinte et limites reprennent le socle DLA-08. Corps JSON limité à 512 Kio et débit local de 30 requêtes/minute/utilisateur. Aucune URL téléchargée, aucun LLM ou outil invoqué, aucun texte ou objet Prisma d'erreur journalisé par la route.

Les documents de test sont synthétiques. CI prévoit la validation de la migration, tests unitaires, deux comptes et des imports concurrents sur PostgreSQL éphémère, vérification des lignes et du contenu cité, puis dump/restauration.

Limites : pas d'interface utilisateur, d'embeddings, de corpus partagé ou de contrôle d'accès documentaire fin, pas de purge autonome par source ni d'export utilisateur. Le débit est local par instance et les documents sont stockés en JSONB sans chiffrement applicatif spécifique. Les extraits sont non fiables ; aucun branchement à un modèle, aucune revendication de résistance complète aux injections. La mise en production reste bloquée par la qualification du backup historique et ces contrôles.
