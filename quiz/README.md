# Quiz web app (Google Sheets + Apps Script)

A quiz page whose questions and results live in a Google Sheet. It is separate
from the dashboard in `demo/`.

> This repository is public. Keep real questions, answers, and results in the
> Google Sheet only.

A second version runs the quiz inside Slack with Workflow Builder:
[`slack-workflow/`](slack-workflow/README.md).

## Requirements

Google Workspace. The quiz takers must be on the same Workspace domain as the
person who deploys it, because that is how the app can read their email address.
With personal `@gmail.com` accounts, or accounts outside the domain, the page
shows an error and records nothing.

## Install

1. Create a new Google Sheet, then open **Extensions > Apps Script**.
2. Replace the contents of `Code.gs` with [`Code.gs`](Code.gs). Add a script file
   named `Slack` (**+ > Script**) and paste in [`Slack.gs`](Slack.gs).
3. Add an HTML file named `Index` (**+ > HTML**) and paste in [`Index.html`](Index.html).
4. Save, reload the Google Sheet, and choose **Quiz > Set up sheets**. Approve
   the permission prompt. Run it even if you already made the tabs yourself.
5. Replace the sample rows with your questions.
6. In Apps Script, choose **Deploy > New deployment > Web app** and set:
   - **Execute as:** Me
   - **Who has access:** Anyone within *your organization*
7. Share the web app URL (it ends in `/exec`).

After changing the code, use **Deploy > Manage deployments > Edit > Version: New
version** to publish it at the same URL. Question changes in the sheet apply
immediately.

## Tabs

| Tab | Contents |
| --- | --- |
| Question Bank | Any number of questions. 3 are drawn at random for each visit. |
| Standard Quiz | 5–10 questions. All are asked, in sheet order. |
| Results | One row per visit: email, scores, chosen answers, status, location. |
| Flagged | Every flagged attempt, newest first, and a flag count per person. |
| Slack Locations | Location code and Slack channel ID, one row per location. |

In both question tabs, row 1 is the header. Column A is the question, column B
the correct answer, and columns C onward the wrong answers (at least one, any
number). Answer order is shuffled. Incomplete rows are skipped.

## Scoring

| What happens | Quiz 1 | Quiz 2 | Flagged |
| --- | --- | --- | --- |
| Page opened, nothing submitted | 0/3 | 0/N | Yes |
| Quiz 1 scored 2/3 or 3/3 | score | N/A | No |
| Quiz 1 scored 0/3 or 1/3, quiz 2 not submitted | score | 0/N | Yes |
| Quiz 2 at 60% or lower (3/5, 6/10) | score | score | Yes |
| Quiz 2 above 60% | score | score | No |

The thresholds are in `CONFIG` at the top of `Code.gs`.

## Slack completion posts (optional)

When someone finishes, the script replies under that location's daily workflow
message: "@name completed the quiz." Scores and pass or fail are not posted.

1. At <https://api.slack.com/apps>, choose **Create New App > From scratch**.
   Under **OAuth & Permissions > Bot Token Scopes**, add `chat:write`,
   `channels:history`, `groups:history`, `users:read` and `users:read.email`.
   Install the app (a Slack admin may need to approve it) and copy the **Bot User
   OAuth Token** (`xoxb-...`).
2. In each location's channel, type `/invite @` followed by the app's name.
3. In Apps Script, open **Project Settings > Script properties** and add
   `SLACK_BOT_TOKEN` with the token. Anyone who can edit the script can read it.
4. Choose **Quiz > Set up sheets**, then fill in the **Slack Locations** tab. Use
   short codes such as `SF` (letters, numbers, `-` and `_`). A channel ID is at
   the bottom of the channel's details panel.
5. In each location's workflow, add the link to the daily message: your web app
   URL followed by `?loc=SF`, using that location's code.
6. After the workflow has posted once, choose **Quiz > Test Slack** and approve
   the new permission. It posts nothing.
7. Publish a new version of the deployment.

The link stays the same every day. A completion goes under the newest workflow
message with that location's link from the last 24 hours, once per person per
message. The plain link, without `?loc=`, still works but posts nothing. The
**Slack Post** column in Results shows what happened for each attempt.

## Things to know

- Every visit is a new attempt. Reloading draws new questions, and the abandoned
  attempt stays flagged.
- A person who is still taking the quiz appears in Flagged until they pass.
- The script rewrites the Flagged tab on every quiz, so don't type in it. To
  remove a flag, delete the row in Results, then choose
  **Quiz > Refresh flagged list**.
- Results columns A (attempt ID) and L (dealt questions and answers) are hidden.
  The script needs both, so don't delete them.
- Correct answers are graded on the server and never sent to the browser. Anyone
  who can open the sheet can see them, so don't share it with quiz takers.

## Tests

```bash
node --test quiz/test/*.test.js
```

The tests run `Code.gs` against in-memory stand-ins for the Google services. They
do not cover a real deployment.
