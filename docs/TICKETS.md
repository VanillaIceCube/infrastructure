# 🎟️ Ticket structure

<a id="ticket-structure"></a>

<a id="title-and-description"></a>

## 📝 Title and description

Give the ticket a short title. Describe the work in plain paragraphs, with as much detail as the reader needs to understand the request. Headings are optional.

Use a table when readers need to compare items, a diagram to show a flow or dependency, or a chart to show a trend in measured data. A screenshot can show the exact UI behavior a ticket refers to.

<a id="fields-and-available-values"></a>

## 🗂️ Fields and available values

| Field | Available values | How to choose |
| --- | --- | --- |
| Assignees | @VanillaIceCube is currently assignable. | Assign ordinary work to its owner and preserve intentional automation routing. |
| Type | `Bug`, `Feature`, `Enhancement`, `Refactor`, `Chore`, `Research` | Choose Bug for unexpected behavior, Feature for new capability, Enhancement for improvement, Refactor for internal restructuring, Chore for maintenance, and Research for investigation. |
| Priority | `P0`, `P1`, `P2`, `P3` | P0 is critical, P1 is high, P2 is normal and P3 is low. Set urgency independently of effort. |
| Domain | `Frontend`, `Backend`, `Cloud`, `Product` | Choose the primary area. UI belongs to Frontend, APIs and data to Backend, CI and deployment to Cloud, and discovery and workflow decisions to Product. |
| Size | `XS`, `S`, `M`, `L`, `XL` | Estimate total effort from extra small to extra large. Revisit the estimate if scope changes. |
| Status | `Backlog`, `Todo`, `In progress`, `In review`, `Done`, `Not planned`, `Duplicate` | Use the lifecycle below and record the evidence for completion. |
| Issue state | Open or closed. | Close as completed, not planned or duplicate according to the outcome. Reopen if work resumes. |

External automations apply labels. Leave existing labels in place and leave Milestone and Projects empty.

<a id="relationships"></a>

## 🔗 Relationships

| Relationship | What to link |
| --- | --- |
| Parent and sub-issues | Use a parent for an umbrella deliverable and sub-issues for independently tracked pieces. Check for an existing parent before changing the hierarchy. |
| Blocked by and blocking | Record which work must finish first. If B must land before A can proceed, A is blocked by B and B is blocking A. |
| Related to | Link peer issues for the same change across JudeVerse. Record adoption and verification on each repo’s own issue. |
| Duplicate of | Identify the surviving issue, carry over any work still needed before closing the duplicate. |
| Security alerts | Keep the source alert URLs and feed markers. For code scanning, use the alert’s tracking control when the issue needs a native link. |

<a id="development"></a>

## 🛠️ Development

Link the published working branch under **Development**. Reuse the branch when it covers the task and update the link if work moves. Reference the implementing PR from the issue and the issue from the PR. Use a plain URL and `Refs #123` while verification or other work is outstanding. Keep the PR to `main` as a reference. A closing keyword or a closing Development link can close the issue before production verification.

<a id="status-and-completion"></a>

## ✅ Status and completion

1. Keep unprioritized work in **Backlog**. Use **Todo** when it is ready to start.
2. Move the ticket to **In progress** when implementation begins. Draft PRs remain here.
3. Move it to **In review** when the implementing PR is ready for review.
4. Mark it **Done** when the repo’s completion condition is met. Keep the ticket open after merge to `main`. Verify that the owner-authorized `env-prod` deployment includes the change and link the deployed revision in a closing comment. The DigitalOcean Docker Agent can provide runtime and readiness evidence.

Use **Not planned** when the owner decides to stop pursuing the work. Use **Duplicate** when a canonical issue already tracks it. Record the decision or the canonical link before closing.
