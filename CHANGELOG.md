# Changelog

## 1.1.0

### Added
- **Leave recent files alone in the whole flow.** With `config set olderThan 1d` ("Leave recent files
  alone" in Settings), tidybot doesn't touch a file that was created or changed in the last day, in
  case someone still uses it. Before, only `scan` and `summary todo` used this setting. Now `propose`
  adds a recent file as skipped, and `apply` doesn't move a file that changed after the plan was made.
  `apply` tells which files stayed, and so do "Tidy up now?" and the result in the web interface. A
  file that you chose yourself in the plan still moves. To move recent files too, give `--any-age` to
  `propose` or `apply`. The plan's note says "added" for a new file, such as a download, and "changed"
  for an older file that someone changed. "About this plan" shows the setting that the plan was made
  with. The setting stays off by default; onboarding now asks about it.

## 1.0.0

### Added
- **Web interface.** `tidybot ui` opens a local page where you review and change a plan, apply it,
  undo moves and search your files. A plan's page is a sorting desk: the files on the left, one
  drawer for each place on the right, and a chute from each place's files to its drawer. Files that
  need your call come first, in groups by why they need it, and each has a default that tidybot
  uses if you skip it. Click or drag a file to change where it goes. To move many files together,
  click "Select", select them, then "Move to…". To give a file a new name, click its name, then type
  the name in its row. The extension stays. You can group the files by place, by file type or not at
  all. You can also edit places, rules, settings and sensitive-file exceptions there, and resolve
  interrupted moves. The page works only on this computer, with the link that the command prints.
  "Tidy up" applies the plan at once; to see what happens and confirm first, turn on "Ask before
  Tidy up" in Settings (`config set confirmApply true`). The switch at the bottom of the sidebar
  sets the theme: light, dark or the same as the system. See "Web interface" in the README.
- **Reopen a plan.** `tidybot plan reopen <id>` copies an applied or discarded plan into a new open
  plan, so you can move its files again after `tidybot undo`. The old plan doesn't change. Only files
  that are back at their original path come into the new plan. For each other file, the output tells
  where it is: still moved (with the `undo` id that puts it back), in the system Trash, or not found.
  Destinations come from your places as they are now. In the web interface, History and the plan's
  page have a "Reopen as a new plan" button.

### Changed
- After an agent proposes or reopens a plan, it recommends that you review the plan in the web
  interface (`tidybot ui`). The guides tell it so, and the output of `propose` and `plan reopen`
  says it too. Review in the chat with `tidybot plan show` is still possible.

### Fixed
- **Memory use of the secret check.** secretlint's profiler kept a record of each check and never
  removed it. A long run, such as `tidybot ui` or a scan of a big folder, could run out of memory.
  tidybot now turns the profiler off.

## 0.2.0

### Added
- **Masking of personal data.** `tidybot config set maskPersonal all` (or a list such as
  `ssn,card,iban`) replaces ID and account numbers, dates of birth and the part of an email address
  before the `@` with labels such as `[SSN]`, `[CARD …1111]` and `[EMAIL]@chase.com`. The words around
  a value stay, so files still sort as before. Masking applies to `scan` and `inspect` excerpts,
  cached summaries, `find` and `summary list`, also to summaries saved before you turned it on. It is
  off by default, and onboarding asks about it. See "Personal data" in the README.
- **Your own secret rules.** `tidybot sensitive add-rule <name> --prefix <text>` or `--regex <pattern>`
  adds a rule for a secret that the built-in rules don't know, such as your company's own tokens.
  Matching files become `sensitive`. `tidybot sensitive rm-rule <name>` removes a rule, and
  `tidybot sensitive rules` lists your rules with the built-in ones.
- **More secrets found:** PGP private key blocks, temporary AWS keys (`ASIA…`), Hugging Face, xAI,
  PyPI and DigitalOcean tokens, relay keys such as `oc_sk_…`, a long `"key": "…"` value, and
  passwords in any `scheme://user:password@host` URL (for example redis or amqp).
- A "Get started" section in the README.

### Changed
- `content.assignment` no longer flags stand-ins for a value, such as `password: ${DB_PASSWORD}`,
  `api_key = <your-key>`, `password = ********` or `Password: ____`, or one plain word, as in
  "Password: required". Setup guides, config templates and forms now keep their excerpts.
- The summarize guide tells subagents not to copy ID, passport, card or account numbers into
  summaries.

### Upgrade notes
- The new rules can flag files that 0.1.0 didn't flag. If a new rule flags harmless files, turn it
  off with `tidybot sensitive allow-rule <id>`.

## 0.1.0

First release on npm.
