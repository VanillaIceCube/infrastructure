# 🔄 Infrastructure workflows

<a id="infrastructure-workflows"></a>

## New GitHub issues

[Triage Project](../.github/workflows/triage-project.yml) adds opened and reopened issues to the JudeVerse board for this repository and its [callers](SETUP.md#judeverse-project-intake). For new issues, Infrastructure also calls [Clerk Kent](https://github.com/VanillaIceCube/agent-hub/blob/main/agents/clerk-kent/README.md) to fill missing fields and link related work. RoboCop maintains its own alert tickets. [Agent Hub](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/WORKFLOWS.md) hosts both compiled gh-aw workflows. Infrastructure provides caller configuration and board policy.

If triage fails, [rerun Triage Project](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/SETUP.md#recovery-and-integrations) on `main` with the existing issue number. Reopening only checks board membership.

<a id="on-pull-requests"></a>

## 🔍 On pull requests

```mermaid
flowchart TD
    pr["PR to any branch except env-prod<br/>Opened, updated, reopened or ready for review"]
    subgraph gates["Independent gates"]
        lints["Lints<br/>Infrastructure lint"]
        tests["Tests<br/>Gateway, release and automation"]
        codeql["CodeQL<br/>Detect scope, then analyze selected languages<br/>and verify scoped analyzer results"]
        dependency_vulnerability["Vulnerability<br/>GitHub Dependency Review"]
        secrets["Secret scan<br/>Gitleaks"]
    end
    subgraph reviewers["AgentHub reviewers · same-repo PRs only"]
        code_review["AI Code Review<br/>Obi-Wan Code-nobi reviews the diff"]
        build_review["AI Build Sheriff Review<br/>Lint Eastwood reviews lint and test evidence"]
        security_review["AI Security Review<br/>RoboCop reviews scanner evidence"]
    end
    subgraph outcome["CI result"]
        result["Required CI<br/>Require all gates and applicable reviews"]
    end
    pr --> lints
    pr --> tests
    pr --> codeql
    pr --> dependency_vulnerability
    pr --> secrets
    pr --> code_review
    lints & tests --> build_review
    codeql & dependency_vulnerability & secrets --> security_review
    lints & tests & codeql & dependency_vulnerability & secrets & code_review & build_review & security_review --> result
    result --> pr_status["PR status<br/>Checks and review results"]
```

<a id="pr-ci-completion-and-pushes"></a>

## 🚀 PR CI completion and pushes

```mermaid
flowchart TD
    subgraph policy["When PR CI completes"]
        run["CI run completes"] --> success{"Successful PR run?"}
        success -->|No| skip["Skip Dependabot policy evaluation"]
        success -->|Yes| evaluate["Check the current PR head and evaluate Dependabot Policy"]
        evaluate --> eligible{"Eligible Dependabot PR to main<br/>with required checks and approvals?"}
        eligible -->|Yes| enable["Request native auto-merge for the expected head"]
        enable --> cleanup["Complete policy, then check for a leftover branch after auto-merge"]
        eligible -->|No| normal["Do not request auto-merge"]
    end
    subgraph mainPush["When main receives a push"]
        main["Push to main"] --> updated["No push-triggered workflow on this branch"]
    end
```

### On push to env-prod or manual deploy

```mermaid
flowchart TD
    push["Push to env-prod"] --> enabled{"Deployment enabled and owner<br/>started the run and any rerun?"}
    retry["Manual gateway deploy on env-prod"] --> enabled
    enabled -->|No| skip["Skip deployment"]
    enabled -->|Yes| auth["Verify reviewed source and owner authorization"]
    auth -->|Authorized| deploy["Launch gateway through gateway transport"]
    auth -->|Rejected| stop["Stop before loading SSH credentials"]
    deploy --> complete["Deploy gateway attempt completes"]
    complete --> report["Record production deployment"]
```

The [reporter](../.github/workflows/ci-record-deployment.yml) records completed attempts that passed gateway authorization. For manual rollback reporting, verify the restored revision, running image and readiness, then dispatch the reporter on `main`. [Gateway Deployment records](../gateway/README.md#github-deployment-records)

<a id="scheduled-runs"></a>

## ⏰ Scheduled runs

```mermaid
flowchart TD
    midnight["Midnight Pacific every day"] --> codeql["CodeQL Alert"]
    midnight --> vuln["Vulnerability Alert"]
    midnight --> malware["Malware Alert"]
    midnight --> scanner["CodeQL Scan"]
    scanner --> scan["Full CodeQL scan and upload"]
    codeql --> feed["Read open code-scanning alerts"]
    vuln --> deps["Read Dependabot vulnerabilities"]
    malware --> advisory["Classify malware advisories"]
    feed & deps & advisory --> triage["RoboCop reconciles each feed<br/>with issues in the calling repo"]
```

<a id="manual-alert-runs"></a>

### Run alert workflows manually

In the repository’s **Actions** tab, select the alert workflow and run it on `main`. **Vulnerability Alert** and **Malware Alert** reconcile their feeds with the repository’s tickets. In Infrastructure, run [CodeQL Scan](../.github/workflows/alert-codeql.yml) to upload results. Run [CodeQL Alert](../.github/workflows/triage-codeql.yml) to reconcile existing alerts with tickets. Both run independently at midnight Pacific. Other repositories keep their manual `scan_only` choice.
