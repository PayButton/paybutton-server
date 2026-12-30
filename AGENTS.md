# Agent instructions

Read [.github/coding-instructions.md](.github/coding-instructions.md) before changing code or tests.

## Pull requests

These are standing instructions: don't wait to be asked for any of the steps below.

1. **Open a PR automatically.** Once the work on a branch is complete, committed and pushed, open a PR against `master` using the [PR template](.github/pull_request_template.md). If the branch already has an open PR, update that one instead.
2. **Assign it to the branch author.** This is the GitHub user who created the branch or, for a branch created by an agent, the person who requested the work. Never assign it to a bot account.
3. **Label it.** Add every existing repository label that fits the change (e.g. `bug`, `documentation` or one of the `enhancement` labels), checking their descriptions to choose. Don't create new labels. Update the labels if the scope of the PR changes.
4. **Watch it until it is merged or closed.** Follow CI results, reviews and comments, using PR event subscriptions where available.
5. **Address feedback as necessary.** Fix CI failures caused by the change and push fixes for valid review feedback to the same branch. If a suggestion is wrong or out of scope, reply explaining why instead of applying it. Ask the branch author when feedback is ambiguous or would significantly change the scope of the PR.

Don't merge or approve the PR; leave that to a human.
