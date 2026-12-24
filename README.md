# BCC Developer Docs Deploy

GitHub Actions that publish a repository's documentation to the [BCC developer portal](https://developer.bcc.no).

| Use | What it does |
|---|---|
| `bcc-code/bcc-developer-docs-deploy@v1` | Builds the whole site with everyone's documentation and uploads it to today's portal |
| `bcc-code/bcc-developer-docs-deploy/publish@v2` | Sends your documentation to the new portal, which renders it. No build and no personal access token |

## Publish with v2

### One item, without a file

Add `.github/workflows/publish-documentation.yml`, and put in your own values below `with`, in both jobs. `paths` decides which changes start it: if your documentation or an `openapi` file is not below `docs/`, change both lists too. If your main branch is not called `main`, change `branches`, and an administrator of the portal allows it once:

```yaml
name: Publish documentation

on:
  push:
    branches: [main]
    paths: [docs/**, .github/workflows/publish-documentation.yml]
  pull_request:
    paths: [docs/**, .github/workflows/publish-documentation.yml]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: publish-documentation-${{ github.ref }}
  cancel-in-progress: true         # the last push is the one that is published

jobs:
  check:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: bcc-code/bcc-developer-docs-deploy/publish@v2
        with:
          check-only: true
          path: services/pdf       # the same values as below
          title: PDF
          summary: PDF from HTML
          owner: core
          docs: docs
  publish:
    if: github.event_name != 'pull_request'
    permissions:
      contents: read
      id-token: write              # proves to the portal which repository this is
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: bcc-code/bcc-developer-docs-deploy/publish@v2
        with:
          path: services/pdf       # where it belongs
          title: PDF
          summary: PDF from HTML
          owner: core
          docs: docs
```

The first publish puts the item on the portal's map, in its menu and in its search. A portal administrator has to allow three things:

- **An item below `guides/`**, and **`visibility: public` from a private repository.** Until then only members can read them.
- **Another branch than `main`.** Until then the portal refuses it.

| Input | | |
|---|---|---|
| `path` | Needed | `services/<name>`, `libraries/<name>`, `infrastructure/<name>`, `guides/<name>` or `applications/<area>/<name>`. The area can be new. At most 100 characters |
| `title` | Needed | At most 40 characters |
| `summary` | Needed | At most 60 characters |
| `owner` | Needed | The team, as in `org-bcc-it-<team>` |
| `docs` | | The folder with Markdown, or one Markdown file, which is sent without its images. Leave it out if there is none yet |
| `group` | | The heading it stands under on the map, such as `Messages`. For an application: the name of a new area |
| `status` | `live` | `planned`, `beta`, `live` or `legacy` |
| `visibility` | `member` | `public`, `member` or `staff` |
| `openapi` | | API specifications, one per line |
| `telemetry` | | Service names in BCC Monitoring, for live status, one per line. At most 10 |
| `product-number` | | The number of the product in the [IT Service Portal](https://it.bcc.no), 1 to 999. "Report a problem" then opens its form with the product chosen. Whoever manages the product in the IT Service Portal can tell you the number. In a `portal.yaml`, without quotes |
| `uses` | | Paths of what it uses, such as `infrastructure/gateway`, one per line |

A list has one value per line:

```yaml
          telemetry: |
            pdf-prod
            pdf-worker-prod
```

The action makes a `portal.yaml` of the inputs, shows it in the log and sends it. Use the inputs or a `portal.yaml` of your own, not both.

### More items, or links: portal.yaml

1. Add a `portal.yaml` in the root of the repository. It has the same fields, for one item or more:

   ```yaml
   version: 1
   items:
     - path: services/pdf          # layer/item, or applications/<area>/<item>
       title: PDF
       summary: PDF from HTML      # at most 60 characters
       owner: core                 # the team, as in org-bcc-it-<team>
       docs: docs                  # folder with Markdown, or one Markdown file without images
       openapi: [docs/openapi.json]
       product-number: 123         # the product's number in the IT Service Portal, without quotes
   ```

   All fields are in [portal.schema.json](publish/portal.schema.json). `links` is the only one that is not an input too: at most 20, each with a `title` and a `url`.

2. Add `.github/workflows/publish-documentation.yml`. If your documentation or an `openapi` file is not below `docs/`, add its place to both `paths` lists, or a change there starts nothing:

   ```yaml
   name: Publish documentation

   on:
     push:
       branches: [main]             # the portal refuses others until an administrator allows them
       paths: [docs/**, portal.yaml]
     pull_request:
       paths: [docs/**, portal.yaml]
     workflow_dispatch:

   permissions:
     contents: read

   concurrency:
     group: publish-documentation-${{ github.ref }}
     cancel-in-progress: true       # the last push is the one that is published

   jobs:
     check:
       if: github.event_name == 'pull_request'
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
         - uses: bcc-code/bcc-developer-docs-deploy/publish@v2
           with:
             check-only: true
     publish:
       if: github.event_name != 'pull_request'
       permissions:
         contents: read
         id-token: write            # proves to the portal which repository this is
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
         - uses: bcc-code/bcc-developer-docs-deploy/publish@v2
   ```

### Both ways

| Input | Default | |
|---|---|---|
| `check-only` | `false` | Checks the inputs or `portal.yaml`, and the files they name. Needs no permission and sends nothing |
| `portal-url` | `https://new.developer.bcc.no` | The new portal starts at this address, while today's portal stays at `developer.bcc.no`. To try it out in the new portal's sandbox: `https://developer.sandbox.bcc.no`. Until the new portal runs there, that address is still today's portal, and publishing fails |
| `directory` | `.` | Where the repository is checked out |

**What is sent:** `portal.yaml`, the specifications it names, and the Markdown, images, JSON, YAML and VuePress configuration in its folders. What a link in a folder points to is sent too, when that is in the same repository.

**What is never sent:** `CLAUDE.md`, `AGENTS.md`, `appsettings*.json`, `.git`, `node_modules`, and files and folders with a dot first in their name, except `.vuepress` and a docs folder you name yourself, such as `.docs`. `docs` cannot be the whole repository.

**Rename or save again:** the portal takes no `:` or emoji in a file name, no two names that differ only in upper and lower case, and no text that is not UTF-8.

**At most:** 5,000 files, 10 MB for one file, 8 MB for all Markdown, JSON, YAML and SVG together, 100 MB for everything, and 25 MB as a zip.

**When the portal refuses it**, the job fails, nothing changes in the portal, and each mistake is an annotation with its file and line, or the input it is about. Warnings don't fail the job.

## Move from v1

1. Put one of the workflows above in the place of the old one, with a `portal.yaml` if you use that. `docs` is the folder you gave as `docs-dir`, and `summary` replaces `description`.
2. The other inputs of v1 have no counterpart: Vue components are not supported.
3. Remove `DEVELOPER_DOCS_DEPLOY_PAT` from the repository's secrets if nothing else uses it.

v2 does not publish to today's portal. To have your pages in both, add v2 beside the v1 workflow, and remove v1 when the new portal has taken over `developer.bcc.no`.

**If you use a commit instead of the tag:** the default of `portal-url` changes when the new portal takes over `developer.bcc.no`. Move to a newer commit then, or publishing fails.

## v1 and the new portal

v1 can send the same documentation to the new portal after it has published to today's. It is off while `portal-url` in [action.yml](action.yml) is empty. When it is on, the step only writes to the log, takes a minute at most and never fails the job. It sends what `portal.yaml` names, or the folder in `docs-dir` when there is none. A run with `env: sandbox` sends nothing there.

## Change an action

- A merge to `main` reaches nobody: repositories use a tag or a commit. A tag reaches all who use it, at once.
- `action.yml` is v1 and `publish/` is v2, on the same branch, so a tag has both. `bcc-developer-docs-deploy@v2` without `/publish` is still v1.
- `pnpm install`, then `pnpm build` after a change in `publish/src`, and commit `publish/dist`. `pnpm test` runs both actions against a stand-in for GitHub and the portals.
- `publish/portal.schema.json` has the rules of `plan/contracts/portal.schema.json` in `bcc-platform-portal`, and descriptions that the messages use. Don't release a rule before the portal has it.
- The limits in `publish/src/portal.mjs` and the rules in `publish/src/portal-files.mjs` are those of `SourceArchive.cs` in the same repository.

## For the owner

- **Protect the `v*` tags** with a tag ruleset for this repository that lets only its owners create, move and delete them.
- **Try it in one repository:** use this action from `main` (`publish@main`) with `portal-url: https://developer.sandbox.bcc.no`, once the new portal runs there. From then on v1 with `env: sandbox` no longer works.
- **Turn it on for everyone who uses `@v1`:** set the default of `portal-url` in `action.yml` to `https://new.developer.bcc.no`, merge, and move the tag. Repositories that pinned a commit get it when they change the commit.

Publish a tag, new or moved, when the change on `main` is tested. A tag is in use as soon as it is pushed: the release
workflow fails for a commit that is not on `main` or whose `publish/dist` is out of date, but cannot take the tag back.

```sh
git fetch origin && git switch --detach origin/main &&
pnpm install --frozen-lockfile && pnpm build && git diff --exit-code -- publish/dist &&
git tag --force v2 && git push --force origin v2
```

Move a tag only for a change that breaks nothing for those who use it. To go back, move it to the commit it was on.
