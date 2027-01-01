# Quiz inside Slack (Workflow Builder)

The quiz runs in Slack with Workflow Builder and a Google Sheet, with no Slack
app. It is separate from the web quiz in the folder above.

> This repository is public. Keep real questions and results in the sheet only.

## 1. Make the sheet

1. Create a **new** Google Sheet, open **Extensions > Apps Script**, replace
   `Code.gs` with [`SlackQuiz.gs`](SlackQuiz.gs), save, and reload the sheet.
2. Choose **Quiz > 1. Set up tabs** and approve the permission prompt.
3. Paste your questions into **Question Bank** (from A2) and **Standard Quiz**
   (from A2, up to 10). Column F, **Where To Study**, is optional. The default for
   blank cells is on the **Settings** tab.
4. Choose **Quiz > 2. Build quizzes**. Day 1 gets the first three questions in
   the bank, day 2 the next three, up to 30 days.
5. Choose **Quiz > 3. Test the sheet**. It should say "All checks passed."

Slack can't record the time, so **Set up tabs** starts a timer that fills the
**Time** column every minute. It also rewrites **Date** to match, whatever Slack
put there. **Log** and **Flagged** show both.

Day 1 is the date in **Start Date** (`Today` tab, J2). Change it to your launch
date.

Set the sheet's time zone under **File > Settings**. It decides when the day
changes.

## 2. Build the workflow

Make one workflow per location. Try it in a test channel first. Don't give the
workflow the same name as the sheet: Slack may create a second spreadsheet with
that name. Every spreadsheet step must point to your sheet.

**Trigger:** When an emoji reaction is used. Pick an emoji nobody uses for
anything else, or ordinary reactions will start the quiz.

"Person" below means the person who used the reaction. Where a step needs an
email, insert that person and choose **Email**. Left as a name, the answers won't
match up.

1. **Select a spreadsheet row**: tab `Today`, where `Key` is `TODAY`.
2. **Add to spreadsheet**: tab `Started`. Date = Date from step 1, Email = person's
   email, Location = type the location's name.
3. **Send a message to a person**: Question 1, 2 and 3 from step 1, with a button
   **Answer**.
4. **Collect info in a form**: three required dropdowns, "Question 1", "Question 2"
   and "Question 3", each with the options `A`, `B`, `C`, `D`.
5. **Add to spreadsheet**: tab `Answers`. Date, Set and Answer Key from step 1,
   Email = person's email, Answer 1 to 3 from the form. Don't put Answer Key in
   any message.
6. **Select a spreadsheet row**: tab `Marks`, where `Email` is the person's email.
7. **Send a message to a person**: "You scored {Score}", then {Feedback}.
8. **Add a branch** on **Result** from step 6, with two branches.

**Branch: Result is `QUIZ2`**

1. **Send a message to a person**: copy each question and its choices from the
   **Standard Form** tab, in order, and add a button **Start**.
2. **Collect info in a form**: one dropdown of `A`, `B`, `C`, `D` per question.
3. **Add to spreadsheet**: tab `Quiz 2 Answers`. Date = Date from step 1, Email,
   Answer Key = **Standard Key** from step 1, then Answer 1 onward.
4. **Select a spreadsheet row**: tab `Marks 2`, where `Email` is the person's email.
5. **Send a message to a person**: Score and Feedback from the step above.
6. **Reply to a message in thread**: reply to the message that was reacted to,
   "{person} completed their start of day workflows." Here, leave the person as a
   name.

**Branch: Result is `PASS`**

1. **Reply to a message in thread**: the same reply as above.

### Other workflows to finish first

To send people through other workflows before the quiz, leave those workflows as
they are. Between steps 2 and 3, add one **Send a message to a person** step for
each, with two buttons: one that opens that workflow's link, and **Done**, which
continues. The next message appears after **Done**. This doesn't check that the
other workflow was completed.

Publish, then add to the daily message: "React with (your emoji) to start your
day."

## Tabs

| Tab | Contents |
| --- | --- |
| Days | Three questions per day, built from the bank. |
| Today | The row the workflow reads. |
| Standard Form | The second quiz, ready to type into the Slack form. |
| Started, Answers, Quiz 2 Answers | Written by Slack. |
| Marks, Marks 2 | Scores and feedback, calculated by formulas. |
| Log | One row per person per day, with both scores. |
| Flagged | Flagged rows from Log, and a count per person. |

## Things to know

- Everyone gets the same three questions on a given day, and they start over
  after 30 days (`CONFIG.DAYS`). Only the first 90 questions are used. Weekends
  count as days.
- A person is flagged if they started the workflow and never answered, or
  scored 0 or 1 out of 3 and didn't score above 60% on the second quiz.
- **Log** scores the first answers sent each day, so a retake can't clear a flag.
  Reacting and not answering also keeps the person flagged for that day, even if
  they react again and answer.
- Rebuilding keeps each question on its day, as long as its row in the bank
  doesn't move. It can change the order of the choices. Past scores don't change.
  If you change **Standard Quiz**, rebuild and retype the second Slack form.
- The formula tabs grade up to 5,000 submissions.
- The sheet holds the answers. Don't share it with quiz takers.

## Tests

`node --test quiz/test/*.test.js` runs the script against a small stand-in for
Google Sheets. It doesn't evaluate the **Flagged** tab's formulas, and nothing
here has run on real Google Sheets or Slack. **Quiz > 3. Test the sheet** checks
the other formulas in your real sheet.
