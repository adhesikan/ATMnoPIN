# Ongoing iOS CI options (research only)

Prepared 2026-12-22. No account, subscription, transfer or purchase has been
made.

**Why this is needed.**
- The free standard `xcode-27` runner is the only GitHub runner a personal
  account can use with Xcode 27.
- It failed to get a runner three times in a row on 2026-12-21 and 2026-12-22.
- `xcode-27-xlarge` needs a GitHub organization on the Team or Enterprise plan.
- Xcode 27 needs an Apple-silicon Mac on macOS 26.6 or later. This Mac runs
  macOS 13.

**How costs are estimated.** One consolidated run uses about 45 macOS minutes
(two simulators, 26 scenarios plus relaunch rounds). A clean run in
December took 36 minutes.

| Option | Xcode 27 | Ongoing cost | Cost per run | Setup | Security | Several apps |
|---|---|---|---|---|---|---|
| **A. GitHub organization on Team**, `xcode-27-xlarge` | Yes. GitHub's own image, M2 5-core (generally available Oct 2026) | $4/user/month. A credit card must be on file. | $0.102/min, so about $4.60. Rounded up per job. No free minutes on a public repo. | Small. The workflow is unchanged apart from the runner label. Needs either a repo transfer to the organization (Railway's GitHub connection must be checked or reconnected) or a CI-only mirror. | Best: short-lived machines run by GitHub; secrets stay in GitHub. | Best fit: one organization for all apps, shared runner settings and budgets. |
| **B. Codemagic** | Listed: 27.0–27.3 per its docs and changelog. Confirm the exact version before use. | Free personal tier: 500 M2 minutes a month, one build at a time. Paid: extra concurrency $49/month, or about $3,990/year fixed. | $0.095/min on M2, so about $4.30, or $0 inside the free tier (about 11 runs a month). | Medium. The workflow has to be ported to `codemagic.yaml`; the bash and Node scripts carry over. About half a day to a day. | A third party gets read access to the repo and holds any signing secrets. | Good, but each app needs its own configuration. |
| **C. Bitrise** | Yes. Stable Xcode 27.2 stack, also 27.3. | Hobby is free, but its allowance is unclear (300 credits or 500 minutes depending on the source). Starter is about $89–99/month. | Inside the plan. | Medium. The workflow has to be ported to `bitrise.yml`. | Third party, as in B. | Good. Plans are built around teams and many apps. |
| **D. Cloud-hosted Mac** (Scaleway, AWS EC2 Mac, MacStadium), used as a self-hosted runner | Yes, if the provider offers macOS 26.6 or later. | Scaleway M4 about €149/month. MacStadium M4 about $119–149/month. | Scaleway about €0.22/h with Apple's 24-hour minimum, so about €5.30 per use. AWS M4 about $1.23/h with a 24-hour minimum, so about $30 per use. | Large. Install Xcode 27 and simulators, register the runner, keep it patched. | Risky on a **public** repo: pull requests from forks could run code on the machine. Needs dispatch-only workflows, a single-use runner and no stored secrets. You manage the host. | Good once built. One host runs one job at a time. |
| **E. Self-hosted Mac you own** | Yes, on Apple silicon with macOS 26.6 or later. Not this Mac (macOS 13). | Hardware, roughly the price of a base Mac mini, paid once. Power. | $0 | Large, as in D, plus the hardware and keeping it on a network. | Same public-repo risks as D, plus the physical machine. | Good. One machine can serve every repo in an organization, one job at a time. |

Prices for B–E come from vendor docs or recent comparison sites and some of
them disagree. Check the vendor's own pricing page before committing to one.

**Recommendation**
- **For several apps over time:** A. The workflows we have stay as they are,
  there are no machines to maintain, and it suits the Sunfish Mobile Accelerator
  pipelines. About $4/month plus about $4.60 per full run.
- **For this repo only, at zero cost:** B on the free tier. It needs one
  porting step, and Xcode 27 should be confirmed on its versions page first.
- D and E are worth it only if builds become frequent enough that a fixed
  monthly cost beats paying per minute.

Sources:
- [GitHub larger runners](https://docs.github.com/en/actions/reference/runners/larger-runners)
- [GitHub runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing)
- [Xcode 27 image GA](https://github.blog/changelog/2026-10-16-xcode-27-runner-image-generally-available/)
- [GitHub plans](https://github.com/pricing)
- [Codemagic Xcode 27 spec](https://docs.codemagic.io/specs-macos/xcode-27-0.md)
- [Codemagic what's new](https://codemagic.io/whats-new)
- [Codemagic pricing summary](https://appforshare.io/blog/codemagic-pricing-2026)
- [Bitrise Xcode 27.2 stack](https://bitrise.io/stacks/stack_reports/osx-xcode-27.2.x)
- [Bitrise pricing summary](https://www.usagepricing.com/blueprint/bitrise)
- [AWS EC2 Mac pricing summary](https://macyou.co/blog/aws-ec2-mac-pricing-explained)
- [Mac cloud comparison](https://runmac.dev/compare)
- [Apple Xcode requirements](https://developer.apple.com/support/xcode/)
