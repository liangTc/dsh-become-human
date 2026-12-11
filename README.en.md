<p align="center">
  <img src="docs/assets/banner-pixel.png" alt="Become Human pixel art banner" width="100%">
</p>

# Become Human

**A Personal Agent with its own persona, memory and autonomous actions, able to extend its capabilities through plugins.**

Human runs in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Its starting persona, shared experiences, feedback and goals inform what it does next. When it lacks a capability, it can propose development and gain that capability with your approval.

[简体中文](README.md) · [Installation](docs/INSTALLATION.md) · [Usage](docs/USAGE.md) · [Test records](docs/TESTING_STATUS.md)

## Core capabilities

- **Persistent persona:** identity, relationships, memories and interests. Optional persona changes have recorded evidence and can be reviewed or reverted.
- **Autonomous action:** choose to act, negotiate or wait based on events and goals; observe authorized work, initiate conversations and advance tasks.
- **Plugin extensions:** add tools, behaviors, events, schedules and pages, with MCP and Skills available for additional workflows.
- **One companion:** continue the same main conversation on the web and a paired phone, with visible actions, outcomes and usage.

## How it extends itself

Human extends its capabilities through this flow:

**Propose a capability gap → Describe the need and scope → Owner approves → Host model develops and tests → Host verifies and installs**

The host installs and manages plugins. New tools remain subject to authorization. This release supports new Human v1 plugins without external runtime dependencies, continuous-run recovery, multiple intents and revisions to future plan steps. [Design and boundaries](docs/CORE_DESIGN.md)

One log-processing plugin completed the full path from an owner request and approval to real-model development, testing, host installation, execution and restart. [Test records](docs/TESTING_STATUS.md)

> **0.7.2** makes one more model call in the same turn if the first returns no visible reply. New sessions start with the neutral Human persona and use one expression guide for everyday chat. [Release notes](https://github.com/liangTc/dsh-become-human/releases/tag/v0.7.2)

## Get started

The development branch includes a Personal Work Assistant preset. Select it during setup and choose which DSH sessions and local work directories it can observe. See the [source installation guide for Linux and macOS Web](docs/INSTALLATION.md#posix-source).

Windows DSH Desktop `0.2.2-rc.3 / rc.5`: download the [0.7.2 combined package](https://github.com/liangTc/dsh-become-human/releases/download/v0.7.2/dsh-become-human-web-0.7.2.tgz), enter its absolute path under **Plugins → Add plugin**, enable it and restart.

Windows DSH Web `0.2.0-rc.2`, Node.js 24+: configure a model in the host. These installation and startup commands pin the tested pnpm `11.28.5` JavaScript CLI without changing global pnpm:

```powershell
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh plugin --profile web add https://github.com/liangTc/dsh-become-human/releases/download/v0.7.2/dsh-become-human-web-0.7.2.tgz --registry=https://registry.npmjs.org/
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh web --no-open
```

Open **Human → Choose a model → Set persona and budget → Create and start**. Autonomy and persona development are off by default. Before upgrading, back up and stop the relevant service as described in the [installation guide](docs/INSTALLATION.md). Source checkouts require a build.

Human depends on the host being available, and model calls incur provider fees. Data is primarily local; configured model, search and IM services receive the content their calls require.

## Development and license

[Plugin lifecycle](docs/PLUGIN_LIFECYCLE.md) · [Behavior API](docs/BEHAVIOR_API.md) · [Page API](docs/EXTENSION_PAGES.md) · [Contributing](CONTRIBUTING.md) · [Issues](https://github.com/liangTc/dsh-become-human/issues)

Original code and documentation use [Apache-2.0](LICENSE). Thanks to [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), [dsh-im](https://github.com/xmanrui/dsh-im) and [Humanizer](https://github.com/blader/humanizer). See [NOTICE](NOTICE) and [third-party notices](THIRD_PARTY_NOTICES.md) for attribution and licenses.
