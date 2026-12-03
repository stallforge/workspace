# Owner actions

These steps are the owner's. An assistant may prepare them but must not do them, and must ask before the first push and before creating any GitHub repository. Record each finished step in `owner-gates.json`. Run `node scripts/freeze-check.mjs` to see what is still open.

## Stops the freeze

1. **Name.** Decide the final product name. Check the trademark. Register the npm scope. When it is registered set `name.npm_scope_registered` to true. The GitHub organization is already registered and the project has no domain, so nothing else is needed. If the freeze must go on before the scope is registered, record an explicit waiver in `name.owner_waiver` with your name, the date and the reason. Until one of the two is done the freeze check reports "blocked" and stops.
2. **Money spot-check.** Pick at least 10 vectors from `contracts/vectors/money-vectors.json` across the categories, work each by hand from the rules in `contracts/specs/money.md`, and compare. Record your name, the date and the vector ids in `money_spot_check`. Until then the spec stays provisional, the freeze check warns, and a 1.0 release of money code is refused.

## Needed before anything is public

3. **GitHub organization.** It is already registered, so there is nothing to create and no gate to set. Check that you are an owner and that its members, default permissions and Actions settings suit private repositories.
4. **GitHub repositories.** Create the GitHub repository for `contracts`, `plugin-sdk` and `workspace` yourself, or tell the assistant to do it, one repository at a time. Never let it create one without asking you first. Set `github_repositories_created`.
5. **First push.** Confirm the first push of each repository yourself. Check first that the repository root and the branch are right (`git -C <path> rev-parse --show-toplevel`, `git -C <path> branch --show-current`) and that no secret or test credential is staged. Set `first_push_confirmed`.
6. **Branch protection.** Protect `main` in each repository: changes only through a pull request from `active-dev`, merged by you with a merge commit. Set `main_protected`.
7. **Signing key.** Register your SSH signing key on GitHub so signed commits show as verified. Set `signing_key_registered`.
8. **Cross-repository token.** Create the token and add it as the repository secret named in `contracts/.github/workflows/cross-repo.yml`, with read access to the dependent repositories. Set `cross_repo_token_set`.
9. **Trusted publishing.** After the name is registered, configure trusted publishing for each package on npm (GitHub-hosted runners only). Check how a brand-new package gets its first trusted-publisher setting, and check the staged publishing command on a dry run before the first release. Set `trusted_publishing_configured`. The packages stay `private` until you decide to publish.

## To review

10. **CI actions.** The workflow files use action versions pinned to full commit SHAs. Check them.
11. **First CI run.** Check that the test matrix passes on Node 26 and on Node 24.15 in all three repositories.
12. **Design choices to review.** Read the section "Design choices to review" in each plan summary. The main ones: plugin names have no npm-style scope; jobs are declared in the manifest and the plugin can only change their schedule; there is no logger area and no number-series area in version 0; an in-flight idempotency entry older than five minutes counts as abandoned; the exponent table is limited to the currencies listed; a column is filterable only when it is in a declared index.
13. **Slots whose handler shape is pending.** Nineteen slots have a suite that reports "shape pending" (not run). Each needs its handler shape written before it can have a real suite.

## Steps added by the runtime release

14. **Repositories.** Confirm the `runtime`, `cli` and `plugin-template` repositories exist on GitHub and the first push of each is done (check the repository root, the branch and that no secret or test credential is staged first). Then record it in `owner-gates.json` as `runtime_cli_template_repositories_pushed`.
15. **Package list.** Read the list of files each package would publish (`npm pack --dry-run` output shown by the assistant) for `contracts`, `plugin-sdk`, `plugin-template` and `cli`, and approve it. Record `package_list_approved`.
16. **First publishes.** Publish the first version of `cli` and `plugin-template` by hand (`npm publish --access public` after a dry run; this needs your 2FA), then configure the trusted publisher for each on npm. Record `cli_and_template_first_publish_done`.
17. **Platform release.** Merge `active-dev` into `main` in each repository, then push the signed tags in the order the release script prints. Record `platform_0_2_0_published` after `npm view` shows the versions.
18. **Pinned links.** After each publish, the assistant pins the sibling links of the next package; review and merge each pin.
19. **Image tag and digest.** Check the Node image patch and digest written into the Dockerfile.
20. **Remote CI.** After the pushes, check that every workflow ran on both Node versions (26.13.0 and 24.15.0) and that the nightly job exists.
21. **Open design decisions.** The assistant lists the design choices that need your review in the owner checklist it writes for you in the planning folder.

## Steps added by the PostgreSQL release

22. **Repository state of database-postgres.** Confirm the `database-postgres` repository exists on GitHub and the first push is done (check the repository root, the branch and that no secret or test credential is staged first). Record `postgres_repository_pushed`.
23. **Package list approval.** Read the `npm pack --dry-run` file list for `contracts`, `plugin-sdk` and `database-postgres`, and approve it. Record `package_list_approved_postgres`.
24. **First manual publish and trusted publisher.** Publish the first version of `database-postgres` by hand after a dry run (2FA), then configure its trusted publisher. Record `database_postgres_first_publish_done`.
25. **Platform 0.3.0 and merges.** Merge `active-dev` into `main` for `contracts` and `plugin-sdk`, push the signed tags, and confirm with `npm view`. Record `platform_0_3_0_published`.
26. **Tag pushes.** Push the signed tags the release script prints for the platform packages, the plugin and the runtime `v0.2.0` tag.
27. **Second vendor result or waiver.** Run a second PostgreSQL vendor (not Supabase) with the probe, or record a waiver of at least 40 characters. Set `second_vendor_result` (vendor label and date) or `second_vendor_waiver` in `owner-gates.json` yourself.
28. **RLS default decision.** Decide whether the row-level security backup stays on by default. Record `rls_default_decided`.
