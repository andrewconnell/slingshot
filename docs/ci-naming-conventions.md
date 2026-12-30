# CI setting naming conventions

Every GitHub Actions repo variable and secret follows the rules below. `.github/settings-names.json` lists every setting, and `scripts/settings-names.test.mts` (run by `npm run test:scripts` on every PR and every push to `main`) fails when a workflow reference and the registry disagree or a name breaks a rule. The rules' executable form is `scripts/settings-names/convention.mts`; change the two together.

## Rules

**R1. Shape.** `VENDOR_SERVICE[_RESOURCE]_ATTRIBUTE[_ENVIRONMENT]`, uppercase, `_` between every word: `CLIENT_ID`, never `CLIENTID`. An account-level identifier may omit the service (`CLOUDFLARE_ACCOUNT_ID`).

**R2. Vendor spelled out.** `AHREFS`, `AZURE`, `CLOUDFLARE`, `GOOGLE`, `MICROSOFT` and `NPM`. Never `CF`, even though Cloudflare is abbreviated that way elsewhere. Never the project name `SLINGSHOT` as a prefix.

**R3. Non-vendor namespaces.** `CI_<TOGGLE>` when the value only changes how a workflow runs (`CI_RELEASE_PLEASE_APP_CLIENT_ID`). `OAUTH_<PROVIDER>_CLIENT_ID` and `_CLIENT_SECRET` for sign-in provider apps (GitHub forbids names starting with `GITHUB_`, so the provider cannot lead). A runtime setting of a deployed service is a vendor resource attribute: `CLOUDFLARE_WORKER_ADMIN_<SETTING>` (`CLOUDFLARE_WORKER_ADMIN_HOSTNAME`).

**R4. Environment.** Only `PRODUCTION` and `PREVIEW`, always last, and only on a name with a twin in the other environment. Both twins carry it. Never `LIVE`.

**R5. Env keys mirror the setting name minus the environment word.** An uppercase key a job exports equals the setting name with `_PRODUCTION` or `_PREVIEW` stripped, so consumers see one environment-agnostic name: `CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID_PRODUCTION }}`. Code that reads the key (Worker `Env` bindings, `.dev.vars.example`) uses that same name. Exceptions are listed per setting in the registry's `envKeys`: keys a tool fixes (`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for `cf`). Lowercase action inputs (`with: client-id:`) are not env keys and are exempt.

**R6. Secret vs variable.** A value is a secret if and only if disclosing it grants an actor a capability. An identifier that only names a resource is a variable, however random it looks (`CI_DEPLOY_ENABLED` is a variable). One exception: an instance value that a public repo's workflow log would expose is a secret, because GitHub prints variables in plain text in step headers (the Cloudflare account, D1, KV links and OAuth namespace, and admin hostname values, the admin allow-list, and the OAuth client ids).

**R7. Booleans end in `_ENABLED`** and hold exactly `true` or `false`. Workflows compare with `== 'true'`, or `!= 'false'` when unset must mean on. A setting with more than two values names its role instead (`_MODE`).

## The registry

`.github/settings-names.json` holds `{ "settings": [ … ] }`, one entry per setting:

| field | meaning |
|---|---|
| `name` | the setting name |
| `kind` | `var` or `secret` |
| `optional` | `true` when the workflow allows the setting to stay unset |
| `envKeys` | export keys allowed beyond the R5 mirror |
| `source` | secrets: where to obtain the value again, since `gh` cannot read a secret back |
| `legacy`, `legacyKind`, `legacyValue` | only during a rename: the target name, target kind, and the value to set instead of copying |

## The guard

`scripts/settings-names.test.mts` scans `.github/workflows/*.yml` and `.github/actions/*/action.yml` and fails when:

1. a `vars.X` or `secrets.X` reference is not registered, or is registered as the other kind (`secrets.GITHUB_TOKEN` is ignored)
1. a registry entry is referenced nowhere
1. an entry's target name (`legacy`, else `name`) breaks R1 to R4, two entries share a target, or a `_PREVIEW` or `_PRODUCTION` name lacks its twin
1. an uppercase env key carrying a setting is neither its R5 mirror nor in its `envKeys`

## Adding or renaming a setting

1. Pick the name with the rules above and add the entry to `.github/settings-names.json` (with `source` for a secret).
1. Reference it from the workflow and export it under its R5 mirror.
1. Run `npm run test:scripts`.
1. Create it: `gh variable set NAME --body …` or `gh secret set NAME`.

GitHub has no rename. To rename, create the new name beside the old one (a `legacy` entry), merge the reference change, confirm every pipeline is green, and only then delete the old name with `gh variable delete` or `gh secret delete`.
