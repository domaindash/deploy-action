# DomainDash deploy tracking

Tell [DomainDash](https://domaindash.io) when you ship something. If a site then goes down, slows down or shows the wrong content, the incident shows what changed just before the first failed check.

```yaml
- uses: domaindash/deploy-action@v1
  if: always()
  with:
    team: team_abc123
    sites: example.com
    status: ${{ steps.deploy.outcome }}
```

You don't need to store a secret. The action uses the short-lived token GitHub gives each job, and works for deployments, releases and other changes such as a plugin update.

[Website](https://domaindash.io) · [Guide](https://docs.domaindash.io/guide/integrations/deploy-tracking) · [Pricing](https://domaindash.io/pricing) · [Contact](https://domaindash.io/contact)

![An open incident in DomainDash: api.lumenstack.io has been down for 3 hours and 59 minutes. Under "What changed around then" it says v1.18.0 was deployed 4 minutes before the first failed check, with the repo and commit.](.github/assets/incident.png)

<p align="center"><sub>An incident in DomainDash, using a demo team's site.</sub></p>

DomainDash also lists recent changes on each site's page. If you use [connected apps](https://docs.domaindash.io/guide/integrations/connected-apps), you can ask your assistant what changed before a site went down.

A change that came just before an incident is a good place to start looking. The timing alone doesn't prove it's the reason.

## Set it up in two minutes

You need a DomainDash team on a trial, Pro or Business plan, and to be its owner or an admin. [Start a free trial](https://domaindash.io) if you don't have one.

1. **Approve your repo.** In DomainDash, go to **Settings → Developers → Changes** and choose **Approve a repo**. You can limit it to one branch or one GitHub environment. Leave the branch empty if you deploy from tags or releases.
2. **Copy the snippet.** It appears under your approved repos, with your team id filled in.
3. **Add it to the workflow that deploys your site.** Put the DomainDash step after your deploy step, and give the deploy step an `id`.

A whole workflow looks like this:

```yaml
name: Deploy

on:
  push:
    tags: ["v*"]

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v6

      - id: deploy
        run: ./deploy.sh

      - uses: domaindash/deploy-action@v1
        if: always()
        with:
          team: team_abc123
          sites: example.com
          version: ${{ github.ref_type == 'tag' && github.ref_name || '' }}
          status: ${{ steps.deploy.outcome }}
```

After your next deploy, the change appears on the same settings page.

- **Update self-hosted runners.** They need version 2.327.1 or later. An older one rejects the action while it sets up the job, so your deploy never runs, and `fail-on-error: false` can't help. GitHub's own runners are fine.
- **Check your permissions.** `id-token: write` lets the job ask GitHub for a token that says which repo it's running in. Once you add `permissions:` to a job, it loses the defaults it had, so list everything the job needs. Most jobs need at least `contents: read`.
- **Keep `if: always()` and `status`.** `if: always()` logs failed deployments too. Without `status`, the action uses the job's status, so a failed test in the same job would be logged as a failed deployment. If the deploy step never ran, the action sends nothing.
- **Keep the whole `version` line.** It sends the tag when a tag starts the workflow, and nothing when a branch does. `github.ref_name` alone would send the branch name, such as `main`.

## Inputs

| Input | Default | What it's for |
| --- | --- | --- |
| `sites` | Required | Domains of the sites that changed, separated by commas or new lines. Up to 50. |
| `team` | | Your DomainDash team id, such as `team_abc123`. Required unless you set `token`. |
| `type` | `deployment` | `deployment` when you shipped something, `release` when you published a version, or `other` for anything else. |
| `status` | The job's status | How a deployment ended. Takes `success` or `failure`; `succeeded` and `failed` work too. `skipped` and `cancelled` send nothing. Ignored for other types. |
| `version` | | The version you shipped, such as `v1.4.0`. Up to 100 characters. |
| `title` | | A short description, up to 200 characters. Required when `type` is `other`. |
| `label` | | Your own category, such as `Plugin update`. Up to 50 characters. |
| `commit` | The workflow's commit | The commit you shipped, if it's a different one. 7 to 64 hexadecimal characters. |
| `environment` | `production` | Where you made the change. Up to 100 characters. |
| `url` | The workflow run | An `https` link to the run or the release notes. Up to 500 characters. |
| `started-at` | | When the change began, such as `2026-12-27T14:00:00Z`. Must be within the last 24 hours. |
| `token` | | A DomainDash deploy token, used in place of GitHub's own token. |
| `fail-on-error` | `false` | Set to `true` to fail the step when the action can't log the change. |
| `api-url` | `https://api.domaindash.io` | The DomainDash API address. Most people never change this. |

## Output

| Output | What it is |
| --- | --- |
| `event-id` | The id of the logged change, such as `chg_abc123`. Empty if the action didn't log one. |

## Recipes

### Log a GitHub release

A `release` says you published a version. It doesn't say the version is live on your site, so log the deployment as well.

```yaml
name: Log the release

on:
  release:
    types: [published]

jobs:
  log:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
      - uses: domaindash/deploy-action@v1
        with:
          team: team_abc123
          sites: example.com
          type: release
          version: ${{ github.event.release.tag_name }}
          url: ${{ github.event.release.html_url }}
```

GitHub doesn't start this workflow for a release that another workflow published with `GITHUB_TOKEN`. In that case, add the step to the workflow that publishes the release.

### Deploy several sites at once

List the domains if one deploy step updates them all:

```yaml
- uses: domaindash/deploy-action@v1
  if: always()
  with:
    team: team_abc123
    sites: |
      example.com
      shop.example.com
      example.org
    status: ${{ steps.deploy.outcome }}
```

If some of them aren't sites on your team, DomainDash logs the change for the others and the action names the ones it left out.

### Deploy each site in a matrix

Each job logs its own site and outcome:

```yaml
name: Deploy

on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
    strategy:
      fail-fast: false
      matrix:
        site: [example.com, example.org]
    steps:
      - uses: actions/checkout@v6

      - id: deploy
        run: ./deploy.sh "$SITE"
        env:
          SITE: ${{ matrix.site }}

      - uses: domaindash/deploy-action@v1
        if: always()
        with:
          team: team_abc123
          sites: ${{ matrix.site }}
          status: ${{ steps.deploy.outcome }}
```

A team can log 60 changes a minute and 1,000 a day.

### Log a plugin update

Use `type: other` for changes that aren't a deployment or a release. It needs a `title`. A `label` groups changes of the same kind. The job needs `id-token: write`, as in the setup above.

```yaml
- run: ./update-plugins.sh

- uses: domaindash/deploy-action@v1
  with:
    team: team_abc123
    sites: example.com
    type: other
    title: Updated WooCommerce to 9.4
    label: Plugin update
```

This one has no `if: always()`, so a failed update logs nothing. Only a deployment can have a status.

### Share one workflow between repos

Put the deploy and the DomainDash step in a reusable workflow:

```yaml
name: Deploy a site

on:
  workflow_call:
    inputs:
      site:
        type: string
        required: true

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v6

      - id: deploy
        run: ./deploy.sh

      - uses: domaindash/deploy-action@v1
        if: always()
        with:
          team: team_abc123
          sites: ${{ inputs.site }}
          status: ${{ steps.deploy.outcome }}
```

Then call it from each repo. The calling workflow must grant `id-token: write` too:

```yaml
name: Deploy

on:
  push:
    branches: [main]

jobs:
  deploy:
    permissions:
      id-token: write
      contents: read
    uses: example-org/workflows/.github/workflows/deploy-site.yml@main
    with:
      site: example.com
```

GitHub's token names the calling repo, so approve each repo that calls the workflow. You don't need to approve the one that holds it.

### Use a deploy token

GitHub's own token works for repos on github.com. You need a deploy token on GitHub Enterprise Server, on GHE.com, or if your organisation uses a custom issuer address for its tokens.

On GitHub Enterprise Server, your server must also be allowed to use actions from github.com. If it isn't, send the change with the [curl command](#any-other-tool). Self-hosted runners there need version 2.327.1 or later too, or the job fails before your deploy runs.

Create one in **Settings → Developers → Changes**. DomainDash shows it once, so copy it into a GitHub Actions secret before you leave the page. The job no longer needs `id-token: write`, and you can leave out `team`.

```yaml
- uses: domaindash/deploy-action@v1
  if: always()
  with:
    token: ${{ secrets.DOMAINDASH_DEPLOY_TOKEN }}
    sites: example.com
    status: ${{ steps.deploy.outcome }}
```

### GitLab

Save a deploy token as a masked CI/CD variable called `DOMAINDASH_DEPLOY_TOKEN`. Then log the change in `after_script`, which GitLab runs whether or not the deploy worked. The job's image needs `curl`.

```yaml
deploy:
  stage: deploy
  script:
    - ./deploy.sh
  after_script:
    - |
      case "$CI_JOB_STATUS" in
        success) status=succeeded ;;
        failed) status=failed ;;
        *) exit 0 ;;
      esac
      curl https://api.domaindash.io/v1/events \
        --silent --show-error --max-time 10 --retry 3 --retry-max-time 30 \
        -H "Authorization: Bearer $DOMAINDASH_DEPLOY_TOKEN" \
        -H "Content-Type: application/json" \
        -H "Idempotency-Key: gitlab-$CI_JOB_ID" \
        -d "{\"type\":\"deployment\",\"status\":\"$status\",\"sites\":[\"example.com\"],\"commit\":\"$CI_COMMIT_SHA\",\"url\":\"$CI_JOB_URL\"}"
```

- The status is the whole job's, so keep tests in a job of their own.
- The `Idempotency-Key` stops curl's own retries from logging the change twice. If you run the job again, it logs a new change.
- If DomainDash refuses the change, you'll see a `message` in the job log. The job doesn't fail.
- `url` must be an `https` address. Leave it out if you open your GitLab over `http`.

### Any other tool

Anything that can send a web request can log a change with a deploy token:

```sh
curl https://api.domaindash.io/v1/events \
  --max-time 10 \
  -H "Authorization: Bearer $DOMAINDASH_DEPLOY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"deployment","status":"succeeded","sites":["example.com"],"version":"v1.4.0"}' \
  || true
```

`--max-time 10` and `|| true` stop the command holding up or failing your deploy if it can't reach DomainDash.

`type` and `sites` are required, and `sites` is a list. You can also send `status` (`succeeded` or `failed`, for deployments only), `version`, `title`, `label`, `commit`, `environment`, `url` and `started_at`. The limits are the same as for the [inputs](#inputs) above, and the [guide](https://docs.domaindash.io/guide/integrations/deploy-tracking#send-a-request-yourself) lists every response. If you leave out `status` or `environment`, DomainDash uses `succeeded` and `production`. It can't work out the commit or a link by itself, so send them if you have them.

## What the action sends

**Don't put secrets or personal details in it: everyone in the team, and any assistant a member connects, can read it.**

- **With GitHub's token**, the action sends the details you set, such as the version and title. It adds the type, and the status if it's a deployment. DomainDash reads the repo, commit and link to the run from the token. The token also names the person who started the run. DomainDash doesn't use or store that.
- **With a deploy token**, the action sends the same details and adds the repo's name. It also adds the commit and a link to the run, unless you set `commit` or `url`.

Each request carries a random key, so a retry can't log the same change twice. DomainDash deletes a change after 13 months. Read our [privacy policy](https://domaindash.io/privacy) for how we handle your data.

## If DomainDash is down

Once the action has started, your job still passes unless you set `fail-on-error: true`. An [older self-hosted runner](#set-it-up-in-two-minutes) can't start it.

The action retries for up to 30 seconds, or up to 90 if DomainDash asks it to wait. After that it adds a warning to the run.

It retries when it can't connect, and when DomainDash is busy or has a fault. It doesn't retry a refusal, such as a repo you haven't approved.

If you'd rather know at once that a change is missing, set `fail-on-error: true` and the step fails.

## Fix a warning

| Warning | What to do |
| --- | --- |
| Add `id-token: write` to this job's permissions, or set the `token` input. | Add the permission to the job, along with any others it needs. For a reusable workflow, add it to the calling workflow too. |
| Runs from forked pull requests can't get a token. | This is part of the warning above. GitHub withholds `id-token: write` and your secrets from these runs. Log changes from a run on your own branch or tag. |
| This repo isn't approved for this team. | Approve the repo in **Settings → Developers → Changes**, and check that `team` matches the id in the snippet there. |
| This repo's approval is limited to another branch. | Tags and releases don't count as a branch. Remove the repo and approve it again with the branch left empty. |
| This repo's approval is limited to another GitHub environment. | Set `environment:` on the job that runs the DomainDash step to the GitHub environment in the approval. That's the job's own setting; the action's `environment` input doesn't count. Or remove the repo and approve it again with the environment left empty. |
| This is not the repo that was approved. | The repo has moved to another owner, or a new repo has taken the old name. Remove it in DomainDash and approve it again. |
| These aren't sites on your DomainDash team | Check the spelling, or add the sites in DomainDash. The action logged the change for the others you listed. |
| None of these are sites on this team, so the change wasn't logged. | Check the domains in `sites`, and that `team` is the team that has them. |
| The `status` input is blank, so nothing was sent. | Give your deploy step an `id`, and use the same one in `status`. |
| The token's audience must be … followed by your team id. | Copy `team` again from the snippet in DomainDash. If you set `api-url`, remove it. |
| This deploy token isn't valid. It may have been revoked. | Create a new deploy token in DomainDash and update your secret. |
| This isn't a valid GitHub Actions token. | If you set `token`, check that the secret holds a whole deploy token, starting with `ddt_`. |
| Only tokens from GitHub Actions on github.com are accepted. | [Use a deploy token](#use-a-deploy-token). |
| Deploy tracking isn't available for this team. | Check that the team is on a trial, [Pro or Business](https://domaindash.io/pricing) plan. If it is, look for an unpaid or ended subscription in the team's billing settings. |

**Self-hosted runners behind a proxy.** Node ignores `HTTPS_PROXY` unless you tell it otherwise, so the action can't connect. Set `NODE_USE_ENV_PROXY` on the step:

```yaml
- uses: domaindash/deploy-action@v1
  if: always()
  env:
    NODE_USE_ENV_PROXY: 1
  with:
    team: team_abc123
    sites: example.com
    status: ${{ steps.deploy.outcome }}
```

## Help and feedback

Email [inbox@domaindash.io](mailto:inbox@domaindash.io) if something doesn't work, or if there's a recipe you'd like us to add. Please email security reports to the same address.

## Working on the action

The action has no dependencies and no build step. You need Node 24 and `openssl` to run the tests:

```sh
node --test
```

Give your pull request a [conventional commit](https://www.conventionalcommits.org) title, such as `feat:` or `fix:`. release-please uses it to work out the next version.

## Licence

[MIT](LICENSE) © DomainDash Platforms Ltd
