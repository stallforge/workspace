# workspace

Tooling for the side by side repositories: one checkout command, one cross-repository test run, one lockstep release script, one rename script and the generator for the Cursor workspace file. Plain Node, no dependencies.

The folder that holds the repositories is called the parent folder here. This repository sits in it next to the others.

## Commands

Run them from this folder.

    REPOS_BASE_URL=https://github.com/<organization> node scripts/sync.mjs          clone missing, fast-forward clean ones
    node scripts/sync.mjs --dry-run                                                 show what would happen
    node scripts/test-all.mjs --install                                             install and test every repository
    node scripts/test-all.mjs --install --cleanup                                   same, with scratch cleanup before and after
    node scripts/cleanup-test.mjs                                                   remove aged test tmp dirs (all repos)
    node scripts/cleanup-test.mjs --postgres --force                                also drop rt_/db_ scratch DBs and roles
    node scripts/cleanup-test.mjs --docker --force                                  also remove leftover pgtest-* containers
    node scripts/gen-workspace.mjs [--check]                                        write the Cursor workspace file
    node scripts/release.mjs --version 0.2.0                                        dry run (the default)
    node scripts/rename-brand.mjs --display <Name> --slug <slug> --scope <@scope>   dry run

Each sibling repository also exposes `npm run cleanup:test` (forwards here with `--repo <name>`). Extra flags pass through (`--dry-run`, `--min-age-minutes 0`, `--postgres`, `--docker`, `--force`).

Sync never forces, resets, cleans or pushes. A folder with local changes, local commits, another branch or no git history is reported and left alone. The base URL must not hold a user name, password or token. Use your normal git login (credential manager or SSH).

## Release flow

1. Write the changelog section for the new version, with a Migration notes heading, in each package repository.
2. `node scripts/release.mjs --version <x.y.z>` must pass. It runs every test command and writes a receipt.
3. `--mode prepare` makes one signed, signed-off commit per repository on `active-dev`.
4. The owner merges each repository into `main` by pull request.
5. On `main`, `--mode tag` makes signed annotated tags and prints the push commands. The owner pushes the tags in order, waiting for each publish job. The publish workflow publishes through npm trusted publishing. This script never holds a token.

## Cross-repository run

`.github/workflows/cross-repo.yml` is the source. The identical copy in `contracts` runs on every contracts change. Private repositories need a read-only token in the secret `CROSS_REPO_READ_TOKEN`.
