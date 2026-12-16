# Third-party notices / 第三方组件

## Usage & Speed Monitor

- Upstream: [yuhuan-dev/antigravity-usage-monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor/tree/v1.6.4)
- Version: [v1.6.4](https://github.com/yuhuan-dev/antigravity-usage-monitor/releases/tag/v1.6.4), source commit [56927eb](https://github.com/yuhuan-dev/antigravity-usage-monitor/tree/56927ebde57d808c32089c213372ea243d1ff85c).
- Copyright (C) 2026 yuhuan-dev.
- [GNU General Public License v3.0 only](LICENSES/usage-monitor-GPL-3.0.txt) (SPDX: GPL-3.0-only). The accompanying file is the exact upstream license and copyright notice.

The upstream application is not included in the release archive. During local assembly, `prepare-ui.mjs` reads only the upstream panel JavaScript, stylesheet and license from the verified publisher archive. The upstream repository linked above contains the matching source and build instructions. The display integration changes in `ui-delta.json` and the corresponding adaptations of the original UI in `panel.mjs` are provided under GPL-3.0-only. On 2026-12-16 the panel was adapted to use Codex usage, Cockpit account rows, local quota history, Windows host layout, and a restricted display bridge instead of the upstream host transport. No upstream installer is run. The original license is also copied to the locally prepared `reference/LICENSE`.

该项目不是上游的官方发行版。装配脚本只下载或读取指定上游压缩包，不在本项目 Release 中分发原版前端、私有安装目录或个人配置。完整装配步骤见 [INSTALL.md](INSTALL.md)。

## External applications

- [Cockpit Tools](https://github.com/jlcodes99/cockpit-tools) is an external data source. Its programs, account data and configuration are not distributed.
- [Codex Dragon Pet](https://github.com/778262/codex-dragon-pet) is an optional external application. Its binaries, artwork and user data are not distributed.
- [Mono.Cecil](https://github.com/jbevain/cecil) is required locally only for the optional pet adapter. It is not bundled.
- Node.js, Windows, OpenAI Codex and Google Antigravity are separate products. The project is independent of their publishers.
