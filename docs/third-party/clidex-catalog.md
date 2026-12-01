# Clidex 目录数据

`src/clidex-index.json` 是 [Clidex 官方索引](https://github.com/syshin0116/clidex/releases/tag/index)的本地投影，跟随 Squad 构建发布。索引版本为 `1`，生成时间为 `2026-11-30T18:59:27Z`。上游 `index.yaml` 的 SHA-256 为 `de55edb4d76979dfb917e6dc8d402546552cf0ba033184a440a3ea3bbeb06e45`。

投影保留 4,968 个有包名或项目链接证据的 CLI 条目。它保留名称、命令别名、描述、可核对的 npm 和 Homebrew formula 包名、项目仓库与主页链接及最多三个用法示例。包名从格式明确的安装记录提取，目录不包含安装命令。文本和链接经过校验，完全相同的记录去重，不同包来源的同名条目仍可分别核对。

使用经过 SHA-256 核对的同一份上游文件重新生成或比对投影。Clidex 的 `index` 发行资产会更新，刷新目录时应核对新文件和上游摘要，再修改导入脚本中的生成时间和指纹。

```sh
node scripts/import-clidex-index.mjs /path/to/index.yaml
node scripts/import-clidex-index.mjs /path/to/index.yaml --check
```

## 署名与许可

用法示例由 [tldr-pages 贡献者](https://github.com/tldr-pages/tldr/graphs/contributors)撰写，由 Clidex 从其英文发布数据收集，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)提供。Squad 筛选、去重并投影记录，保留示例文本和占位符。[tldr-pages 许可](https://github.com/tldr-pages/tldr/blob/main/LICENSE.md) · [Clidex 索引收集流程](https://github.com/syshin0116/clidex/blob/v0.5.0/.github/workflows/build-index.yml)

[Clidex 许可](https://github.com/syshin0116/clidex/blob/v0.5.0/LICENSE)如下。

```text
MIT License

Copyright (c) 2026 syshin0116

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
