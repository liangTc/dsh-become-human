<p align="center">
  <img src="docs/assets/banner-pixel.png" alt="Become Human pixel art banner" width="100%">
</p>

# Become Human

**A Personal Agent with its own persona, memory and autonomous actions, able to extend its capabilities through plugins.**

Human runs in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Its starting persona, shared experiences, feedback and goals inform what it does next. When it lacks a capability, it can propose development and gain that capability with your approval.

[简体中文](README.md) · [Installation](docs/INSTALLATION.md) · [Usage](docs/USAGE.md) · [Open work](docs/UPGRADE_BACKLOG.md) · [Test records](docs/TESTING_STATUS.md)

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

> **The latest release** adds support for Windows Desktop 0.3.0-rc.2, syncs model settings saved in DSH, improves interrupted replies and timeline exports, and simplifies tasks and settings. [Release notes](https://github.com/liangTc/dsh-become-human/releases/latest)

## Get started

**Desktop** supports DSH `0.2.2-rc.3` and `0.2.2-rc.5`, plus `0.3.0-rc.2` on Windows. Enter the absolute path to the downloaded tgz under **Plugins → Add plugin**, enable it and restart. [Prebuilt package](https://github.com/liangTc/dsh-become-human/releases/latest/download/dsh-become-human-web.tgz)

**Web** requires DSH `0.2.0-rc.2` and Node.js 24+. Configure a model in the host, then run the following commands. On Windows, follow the [PowerShell instructions](docs/INSTALLATION.md#从-npm-安装).

```sh
human_version=$(npm view dsh-become-human-web@latest version --registry=https://registry.npmjs.org/) &&
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh plugin --profile web add "dsh-become-human-web@${human_version:?}" --registry=https://registry.npmjs.org/
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh web --no-open
```

Open **Human → Choose a model → Set persona and budget → Create and start**. Autonomy and persona development are off by default. Before upgrading, back up and stop the relevant service as described in the [installation guide](docs/INSTALLATION.md). Source checkouts require a build.

Human depends on the host being available, and model calls incur provider fees. Data is primarily local; configured model, search and IM services receive the content their calls require.

## Development and license

Build your first extension with the [checklist tool example](docs/examples/human-checklist-tool/README.md), or follow the [guide to Human’s approved plugin development](docs/PLUGIN_DEVELOPMENT.md). The [online plugin author handbook](https://liangtc.github.io/dsh-become-human/) includes Chinese tutorials and three installable examples. For an offline copy, run `npm run docs:build` at the repository root and open `dist/handbook/index.html`.

[Plugin lifecycle](docs/PLUGIN_LIFECYCLE.md) · [Behavior API](docs/BEHAVIOR_API.md) · [Page API](docs/EXTENSION_PAGES.md) · [Contributing](CONTRIBUTING.md) · [Issues](https://github.com/liangTc/dsh-become-human/issues)

Original code and documentation use [Apache-2.0](LICENSE). Thanks to [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), [dsh-im](https://github.com/xmanrui/dsh-im) and [Humanizer](https://github.com/blader/humanizer). See [NOTICE](NOTICE) and [third-party notices](THIRD_PARTY_NOTICES.md) for attribution and licenses.
