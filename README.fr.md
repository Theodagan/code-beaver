<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/hero-dark.svg">
  <img src="docs/brand/hero.svg" alt="Code Beaver, des revues qui survivent au chat. Un castor s'appuie sur une pile de constats retenue par un barrage." width="100%">
</picture>

**Capturez les preuves. Gardez les constats. Suivez chaque correctif jusqu'au bout.**

[Démarrer](#démarrer) · [Fonctionnement](#de-la-revue-à-la-résolution) · [Personnaliser](#un-cœur-public-un-workflow-privé) · [Documentation](#documentation)

[English](README.md) · **Français**

[![Licence : MIT](https://img.shields.io/badge/licence-MIT-102333)](LICENSE)
![Hôtes : OpenCode, Orca, Claude Code, Codex, CLI](https://img.shields.io/badge/h%C3%B4tes-OpenCode%20%C2%B7%20Orca%20%C2%B7%20Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20CLI-E77732)

</div>

Code Beaver donne à vos agents de code un backlog de revue commun. Il capture le code à relire,
conserve les constats au-delà d'une seule conversation et vous laisse choisir les correctifs à
planifier, déléguer, reporter ou vérifier. Vos agents enquêtent et implémentent ; Code Beaver garde
ensemble les preuves, les décisions et leur suivi.

Utilisez-le dans **OpenCode**, **Claude Code** ou **Codex**, dans le **panneau natif d'Orca** ou depuis
un terminal. Tous utilisent le même daemon local et partagent donc les constats d'un même checkout et
d'une même branche.

## De la revue à la résolution

```mermaid
flowchart LR
    A[Capturer le code] --> B[Revue par un agent]
    B --> C[Constats conservés]
    C --> D[Trier et orienter]
    D --> E[Planifier ou déléguer]
    E --> F[Signaler et vérifier la résolution]
    F --> C
```

| | Ce que vous obtenez |
|---|---|
| **Des preuves à portée de main** | Des revues de diffs, de plages de commits ou du code actuel, avec l'identité des sources et les rapports conservés. |
| **Des constats qui ont un cycle de vie** | Identifiants stables, sévérité, historique, regroupement par revue, vos consignes, et des actions explicites pour ignorer, reporter ou résoudre. |
| **Des correctifs à vos conditions** | Sélectionnez des constats et les correctifs recommandés, ou écrivez vos propres consignes. Déléguez un par un, confiez un lot à Plan ou demandez une vérification. |
| **Des explications visuelles** | Un agent retrace le chemin d'appel ; le serveur lit le vrai code source et produit du HTML, un tableau Excalidraw modifiable et/ou du Markdown. |
| **Un seul backlog pour tous les hôtes** | OpenCode, Orca, Claude Code, Codex et la CLI partagent les documents du checkout via un daemon Rust local, avec contrôle des révisions. |
| **Un cœur que vous pouvez adapter** | Des skills de revue et des agents publics, avec modèles, permissions et fichiers d'instructions privés, et des workflows de présentation facultatifs. |

### Un constat, c'est plus qu'un message de chat

Consultez ses preuves, le correctif proposé, vos consignes et son historique. Demandez s'il est
toujours d'actualité, appliquez un patch exact s'il y en a un, demandez une explication ou envoyez le
travail choisi à un agent. Exportez les revues en rapports Markdown dans `docs/reports/`, en anglais
ou en français.

L'agent qui implémente un correctif le signale après l'avoir intégré. Une vérification réévalue le
constat par rapport au code actuel. La fin du travail d'un agent ne suffit pas à clore un constat, et
une nouvelle revue sans problème n'efface pas les constats plus anciens.

Dans OpenCode, **Dispatch to Plan** transmet les constats, correctifs et consignes sélectionnés à
votre agent de planification, dans la conversation en cours. Le dossier passe par un contexte de
requête masqué ; le chat affiche un court accusé de réception. Les instructions de votre agent Plan
régissent la planification et l'approbation.

## Démarrer

Une seule commande (interactive ; choisissez parmi OpenCode, Orca et les plugins expérimentaux Claude Code et Codex, sans token npm) :

```sh
curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash
```

Elle installe le daemon partagé dans `~/.code-beaver/bin`, déclare le plugin OpenCode dans
`opencode.json` (serveur) et dans le `cli.json` global (TUI), avec une sauvegarde à côté de chaque
fichier et en préservant les commentaires JSONC et les virgules finales, puis installe le plugin Orca
depuis le catalogue Code Beaver. Les plugins Claude Code et Codex sont **expérimentaux** : ils viennent
de la branche `dev` de ce dépôt, et seulement si vous les choisissez ou passez `--claude`, `--codex` ou
`--all`. Sans terminal pour poser la question, elle installe les plugins OpenCode et Orca selon ce qui
se trouve dans votre `PATH`.
Des options non interactives sont disponibles :
`install.sh [--opencode] [--orca] [--both] [--claude] [--codex] [--all] [--opencode-source release|npm] [--orca-source catalog|folder] [--approve-orca] [--version vX.Y.Z]`.

**Rester à jour.** Le plugin Orca provient du catalogue de ce dépôt
(`orca plugin catalog add Theodagan/code-beaver`, puis `orca plugin install theodagan.code-beaver`) :
Orca le met donc à jour lui-même. Le plugin OpenCode suit les versions tout seul avec
`--opencode-source npm` (`@theodagan/code-beaver-opencode@latest` ; nécessite un token GitHub avec
`read:packages` dans `~/.npmrc`) ; l'installation par défaut, sans token, se met à jour quand vous
relancez l'installateur. Tous deux maintiennent le daemon partagé au moins à leur propre version, en le
téléchargeant depuis la release si besoin. Les plugins Claude Code et Codex ne téléchargent jamais le
daemon : relancez l'installateur pour le mettre à jour, ainsi que ces plugins.

Pour installer depuis les sources, clonez le dépôt puis choisissez votre hôte :

```sh
git clone https://github.com/Theodagan/code-beaver.git
cd code-beaver
```

### OpenCode

Nécessite Bun, Node.js et un hôte OpenCode compatible avec l'**API de plugins v2** utilisée par
`@opencode/plugin` 2.1.0. En mode autonome, les services de revue et les explications natives
s'exécutent dans le serveur du plugin, sans daemon.

```sh
cd packages/opencode
bun install
```

Le plugin déclare lui-même les agents `Sherlock`, `debug` et `hound` depuis ce paquet. Un fichier
d'agent personnel du même nom est prioritaire (s'il ne contient pas la ligne `Bundled identity`) ;
gardez vos originaux sous d'autres noms, comme `legacy-Sherlock`.

Ajoutez ceci à votre `opencode.json`, en remplaçant `/absolute/path/to/code-beaver` par le chemin de
votre checkout :

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/code-beaver/packages/opencode/plugins/code-beaver",
      "options": {
        "reviewerId": "Sherlock",
        "planAgent": "plan"
      }
    }
  ]
}
```

Déclarez la partie TUI (barre latérale, panneau, cartes de chat) dans le fichier global
`~/.config/opencode/cli.json`, seul endroit d'où OpenCode charge les plugins de terminal :

```json
{ "plugins": ["/absolute/path/to/code-beaver/packages/opencode/plugins/code-beaver"] }
```

Conservez vos autres plugins. Redémarrez OpenCode, sélectionnez Sherlock et demandez-lui de relire vos
modifications non commitées, ou lancez une revue depuis la barre latérale Code Beaver.

**Le daemon.** Chaque plugin le cherche dans `~/.code-beaver/bin/code-beaver` (l'installateur l'y
place, et les plugins OpenCode et Orca le maintiennent au moins à leur propre version) : tous les hôtes
partagent ainsi les mêmes constats. Depuis les sources, compilez-le comme indiqué plus bas et
réglez l'option `daemonPath` sur `target/release/code-beaver` (un chemin configuré n'est jamais
remplacé). Le mode partagé refuse de démarrer si le daemon est indisponible ; il ne crée jamais en
silence une base de constats séparée. Le stockage autonome (`daemon: false`) est un choix explicite.

[Installation, options et extensions d'agents pour OpenCode (en anglais) →](packages/opencode/README.md)

### Orca

Nécessite Rust/Cargo et Orca **1.4.274 ou plus récent**, avec sa CLI de plugins.
Lancez ces commandes à la racine du dépôt :

```sh
scripts/build-orca.sh
orca plugin install ./packages/orca
```

Orca renvoie une empreinte de permissions. Vérifiez les accès demandés, puis relancez l'installation
avec l'argument `--approve <fingerprint>` indiqué. Ouvrez ensuite le panneau **Code Beaver**.

Lancez une revue, choisissez son périmètre et son relecteur, puis consultez les constats dans le
panneau. Le plugin suit votre espace de travail, affiche les constats ouverts dans la barre d'état et
lance des agents pour le travail que vous déléguez. `scripts/build-orca.sh` compile le daemon dans
`packages/orca/bin` ; indiquez-le dans le réglage **Daemon path** du plugin pour utiliser cette version.

### Claude Code (expérimental)

Nécessite la CLI Claude Code et le daemon, que l'installateur met en place (`install.sh --claude`). Pour
ajouter uniquement le plugin :

```sh
claude plugin install code-beaver --marketplace Theodagan/code-beaver@dev
```

Ouvrez une nouvelle session et tapez `/beaver` pour afficher les constats ouverts, avec les actions
**Fix**, **Check**, **Defer**, **Ignore** et **Resolve**, ou `/beaver review` pour lancer une revue par un
sous-agent en lecture seule. La barre d'état affiche le nombre de constats ouverts. Dans Orca, une session
peut aussi exécuter les revues lancées depuis le panneau d'Orca. L'application de bureau Claude n'est pas
encore prise en charge.

Depuis un clone de la branche `dev`, lancez `claude --plugin-dir packages/claude`.

[Commandes, permissions et limites pour Claude Code (en anglais) →](https://github.com/Theodagan/code-beaver/tree/dev/packages/claude)

### Codex (expérimental)

Nécessite une CLI Codex avec plugins (testé avec la 0.180.0), `python3` 3.9 ou plus récent, et le daemon,
que l'installateur met en place (`install.sh --codex`). Pour ajouter uniquement le plugin :

```sh
codex plugin marketplace add Theodagan/code-beaver --ref dev
codex plugin add code-beaver@code-beaver
```

Ouvrez une nouvelle session et demandez-lui de relire vos modifications non commitées, de lister les
constats ouverts ou d'en corriger un. Le bac à sable de Codex bloque le socket du daemon : le plugin passe
donc par un petit serveur MCP local qui s'exécute hors du bac à sable. Un affichage `/statusline` facultatif
indique le nombre de constats ouverts.

[Skills, outils et barre d'état pour Codex (en anglais) →](https://github.com/Theodagan/code-beaver/tree/dev/packages/codex)

### CLI et autres agents

Compilez le daemon et la CLI, puis ajoutez `target/release/code-beaver` à votre `PATH` :

```sh
cargo build --release
```

Depuis un checkout relu :

```sh
code-beaver findings
code-beaver finding CB-0003
code-beaver resolve CB-0003 --note "Guarded the index and added a regression test"
code-beaver assess CB-0003 absent --note "Removed in a later commit"
code-beaver status
code-beaver help
```

Via la CLI, les agents peuvent lire les briefs, publier des rapports de revue, consulter les constats
et signaler les résolutions. Le daemon démarre à la demande ; il n'exécute pas de modèle lui-même.

## Un cœur public, un workflow privé

Le paquet OpenCode public comprend huit skills Code Beaver, les agents Sherlock, debug et hound, le
brainstorming, les diagnostics Orca et l'aide à la récupération de permissions.

Gardez le choix des modèles dans les entrées natives `agents`. Ajoutez vos permissions et instructions
privées dans les `options` du plugin Code Beaver, sans recopier le prompt public :

```json
{
  "agents": {
    "Sherlock": {
      "permissions": [{ "action": "skill", "resource": "my-private-skill", "effect": "allow" }],
      "instructions": ["~/.config/opencode/instructions/sherlock-personal.md"]
    }
  }
}
```

Les règles s'ajoutent après celles de l'agent et l'emportent donc sur ses règles générales (ce n'est
pas le cas des `agents.<id>.permissions` natives : OpenCode les fusionne avant les règles Markdown des
agents). Les fichiers d'instructions n'enrichissent que le contexte de l'agent nommé et se chargent au
démarrage du plugin.

Plannotator, les workflows autonomes d'explication visuelle et vos autres skills personnels
s'installent à part et se configurent de façon privée. L'action Explain native du plugin public ne
nécessite aucun service de revue externe. Les demandes Explain d'OpenCode lient la publication à la
version du constat, à l'époque de réinitialisation, au checkout et à l'empreinte du code source
actuel ; une demande périmée doit être préparée et étudiée de nouveau. Les documents générés indiquent
que leur source est le code actuel du checkout.

## État local, contexte partagé

```text
OpenCode plugin ─────┐
Orca plugin ─────────┤
Claude Code plugin ──┼── local Unix socket ── Rust daemon ── SQLite
Codex plugin ────────┤                       checkout + branch
Agent / CLI ─────────┘

OpenCode standalone: plugin server ── OpenCode storage
```

- **Persistance locale.** Le daemon stocke localement les constats et les preuves conservées. Les
  agents et fournisseurs de modèles que vous configurez déterminent où les données de revue sont traitées.
- **Par checkout et par branche.** Des worktrees différents gardent des constats séparés. Les hôtes
  partagent leurs données s'ils pointent vers le même checkout et la même branche et utilisent le même
  environnement de daemon.
- **Conservation limitée.** Par défaut, 30 jours pour les constats et les preuves et 15 jours pour les
  vues de revue, réglable par checkout. Le daemon s'arrête par défaut après 30 minutes d'inactivité.
- **Mode de stockage explicite.** OpenCode exige le daemon par défaut. Utilisez `daemon: false` pour le
  stockage autonome ; les données autonomes existantes ne sont pas importées automatiquement dans le daemon.

Les données du daemon se trouvent dans `~/Library/Application Support/code-beaver/` sur macOS et dans
`$XDG_DATA_HOME/code-beaver/` sur Linux. `CODE_BEAVER_HOME` change l'emplacement des données ;
`CODE_BEAVER_SOCKET` change le socket. Gardez les mêmes valeurs pour tous les hôtes.

## Essayer en environnement isolé

Le bac à sable local donne à OpenCode une configuration, des sessions et des caches séparés, tout en
partageant le daemon avec Orca. Il ouvre un projet de démonstration avec une revue déjà remplie, pour
explorer l'interface avant de lancer un relecteur :

```sh
scripts/opencode-sandbox.sh
scripts/opencode-sandbox.sh /path/to/your/project
```

Pour un conteneur séparé, avec son propre daemon :

```sh
scripts/opencode-docker.sh
scripts/opencode-docker.sh /path/to/your/project
```

Les deux acceptent `--host-auth` pour copier explicitement vos connexions aux fournisseurs OpenCode dans
l'environnement de test. Consultez le [guide de tests fonctionnels](docs/functional-testing.md) (en
anglais) pour vérifier les workflows entre hôtes et en conditions réelles.

## Documentation

Ces guides sont en anglais.

| Guide | À consulter pour |
|---|---|
| [OpenCode](packages/opencode/README.md) | L'installation, les réglages, les skills et les extensions d'agents privées |
| [Claude Code](https://github.com/Theodagan/code-beaver/tree/dev/packages/claude) (expérimental) | Le panneau `/beaver`, le relecteur en lecture seule et le mode compagnon d'Orca |
| [Codex](https://github.com/Theodagan/code-beaver/tree/dev/packages/codex) (expérimental) | Les skills, le serveur MCP et la barre d'état |
| [Tests fonctionnels](docs/functional-testing.md) | Le bac à sable, Docker et les workflows sur les vrais hôtes |
| [Protocole du daemon](docs/protocol.md) | Les méthodes RPC locales et les contrats d'intégration |
| [Architecture OpenCode](packages/opencode/plugins/code-beaver/src/README.md) | Les services, ports, adaptateurs et la structure de l'interface |

## Développement

Utilisez Rust/Cargo, Bun, Node.js et la CLI d'Orca pour lancer toutes les vérifications :

```sh
scripts/check.sh
```

Cela inclut `scripts/opencode-install-e2e.py`, qui empaquette le plugin OpenCode, lance le vrai
installateur dans un environnement OpenCode isolé, contrôle les permissions effectives des agents sur un
serveur privé et vérifie que les parties serveur et TUI se chargent dans un vrai terminal. Définissez
`CB_E2E_MODEL=provider/model` pour ajouter un échange réel avec Sherlock (il utilise vos connexions aux
fournisseurs et supprime sa session).

| Dossier | Rôle |
|---|---|
| `crates/cb-core` | Types du domaine, constats, revues, rapports et délégation |
| `crates/code-beaver` | Daemon, capture Git, stockage SQLite et CLI |
| `packages/opencode` | Agents natifs, skills de revue, services serveur et interface terminal |
| `packages/orca` | Panneau natif, intégration à l'espace de travail et lancement d'agents |
| `packages/claude` (branche `dev`) | Mod Claude Code expérimental : panneau de constats, sous-agent relecteur et skills |
| `packages/codex` (branche `dev`) | Plugin Codex expérimental : serveur MCP et skills |

Les rapports de bugs et les contributions sont les bienvenus. Indiquez l'hôte et sa version, le périmètre
de la revue et une reproduction minimale ; utilisez si possible la démo isolée, et masquez le code privé
et les identifiants dans les logs.

## Licence

[MIT](LICENSE).
