# BCC Developer Docs Deploy

GitHub Actions that publish a repository's documentation to the [BCC developer portal](https://developer.bcc.no).

| Use | What it does |
|---|---|
| `bcc-code/bcc-developer-docs-deploy@v1` | Builds the whole site with everyone's documentation and uploads it to today's portal |
| `bcc-code/bcc-developer-docs-deploy/publish@v2` | Sends your documentation to the new portal, which renders it. No build and no personal access token |

## Publish with v2

1. Add a `portal.yaml` in the root of the repository. It says where the documentation goes and which folders to send:

   ```yaml
   version: 1
   items:
     - path: services/pdf          # layer/item, or applications/<area>/<item>
       title: PDF
       summary: PDF from HTML      # at most 60 characters
       owner: core                 # the team, as in org-bcc-it-<team>
       docs: docs                  # folder with Markdown, or one Markdown file
       openapi: [docs/openapi.json]
   ```

   All fields are in [portal.schema.json](publish/portal.schema.json).

2. Add `.github/workflows/publish-documentation.yml`:

   ```yaml
   name: Publish documentation

   on:
     push:
       branches: [main]             # the default branch; the portal refuses others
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

| Input | Default | |
|---|---|---|
| `check-only` | `false` | Checks `portal.yaml` and the files it names. Needs no permission and sends nothing |
| `portal-url` | `https://developer.bcc.no` | Set it to the new portal's own address until that portal has taken over `developer.bcc.no` |
| `directory` | `.` | Where the repository is checked out |

**What is sent:** `portal.yaml`, the specifications it names, and the Markdown, images, JSON, YAML and VuePress configuration in its folders. What a link in a folder points to is sent too, when that is in the same repository.

**What is never sent:** `CLAUDE.md`, `AGENTS.md`, `appsettings*.json`, `.git`, `node_modules`, and files and folders with a dot first in their name, except `.vuepress` and a docs folder you name yourself, such as `.docs`. `docs` cannot be the whole repository.

**When the portal refuses it**, the job fails, nothing changes in the portal, and each mistake is an annotation with its file and line. Warnings don't fail the job.

## Move from v1

1. Add `portal.yaml`. `docs` is the folder you gave as `docs-dir`, and `title` and `summary` replace `title` and `description`.
2. Put the workflow above in the place of the old one. The other inputs of v1 have no counterpart: Vue components are not supported.
3. Remove `DEVELOPER_DOCS_DEPLOY_PAT` from the repository's secrets if nothing else uses it.

v2 does not publish to today's portal, so wait until the new one has taken over, or keep both workflows until then.

## v1 and the new portal

v1 can send the same documentation to the new portal after it has published to today's. It is off while `portal-url` in [action.yml](action.yml) is empty. When it is on, the step only writes to the log, takes a minute at most and never fails the job. It sends what `portal.yaml` names, or the folder in `docs-dir` when there is none. A run with `env: sandbox` sends nothing there.

## Change an action

- A merge to `main` reaches nobody: repositories use a tag or a commit. A tag reaches all who use it, at once.
- `action.yml` is v1 and `publish/` is v2, on the same branch, so a tag has both. `bcc-developer-docs-deploy@v2` without `/publish` is still v1.
- `pnpm install`, then `pnpm build` after a change in `publish/src`, and commit `publish/dist`. `pnpm test` runs both actions against a stand-in for GitHub and the portals.
- `publish/portal.schema.json` is a copy of `plan/contracts/portal.schema.json` on `main` in `bcc-platform-portal`. Copy it when a change to it is merged there, not before.

## For the owner

- **Protect the `v*` tags** with a tag ruleset for this repository that lets only its owners create, move and delete them. Today everyone with write access can move `v1`, and with it change what runs in the repositories that use it, with their tokens.
- **Try it in one repository:** use this repository's `main` with `portal-url` set.
- **Turn it on for everyone who uses `@v1`:** set the default of `portal-url`, merge, and move the tag. Repositories that pinned a commit get it when they change the commit.

Publish a tag, new or moved, when the change on `main` is tested:

```sh
git fetch origin
git tag --force v2 origin/main
git push --force origin v2
```

Move a tag only for a change that breaks nothing for those who use it. To go back, move it to the commit it was on.
