export interface ArtifactRequest { name: string; explicit: boolean; purpose?: 'extract' }

const quotedFilename = /`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|“([^”\n]+)”|「([^」\n]+)」/;
const revisionCommand = new RegExp(/^(?:修改|修订|更新|改写)\s*(产物\s*)?/.source
  + `(?:${quotedFilename.source}|${/([^\s，,。；;！!？?]+)/.source})`);
const bareFilenameCharacter = /[^\s，,。；;！!？?`"'“”「」《》:]/.source;
const markdownSuffix = /\.(?:markdown|md)/.source;
const unquotedMarkdown = `${bareFilenameCharacter}+${markdownSuffix}`;
// Prefer a complete filename followed by punctuation or whitespace.
const separatedFilename = `(${unquotedMarkdown})${/(?=\s|[，,:：])/.source}`;
const locativeFilename = `(${bareFilenameCharacter}+?${markdownSuffix})${/(?=[中里内])/.source}`;
// The lookahead fixes the longest Markdown prefix before matching the operation.
const bareFilename = `(?=(?<filename>${unquotedMarkdown}))\\k<filename>`;
const extractionCommand = new RegExp(
  /^(?:从|基于|根据)\s*(?:上一轮|上轮|上一次|上次|前一轮)(?:\s*(?:已交付|交付)?的)?\s*(?:(?:Markdown(?:\s+产物)?|产物)\s+)?/.source
  + `(?:${quotedFilename.source}|${/《([^》\n]+)》/.source}|${separatedFilename}|${locativeFilename}|${bareFilename})`
  + /\s*(?:[中里内]\s*)?[，,:：]?\s*(?:提炼|提取|摘录|归纳|总结|概括)/.source, 'i');

function directArtifactText(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '')
    .split('\n').filter(line => !/^\s*>|^(?: {4}|\t)/.test(line)).join('\n').trim();
}

/** Only the target of a direct user command can select a delivered artifact. */
export function parseArtifactRequest(text: string): ArtifactRequest | undefined {
  const direct = directArtifactText(text).replace(/^(?:@[\w-]+\s+)?(?:(?:请|麻烦)\s*)?/, '');
  const revision = revisionCommand.exec(direct);
  const extraction = revision ? null : extractionCommand.exec(direct);
  const target = revision?.slice(2) ?? extraction?.slice(1);
  const name = target?.find(value => value !== undefined)?.trim();
  const explicit = !!revision?.[1] || !!extraction;
  if (!name || /[/\\:]/.test(name)
    || ((!explicit || extraction) && !/\.(?:md|markdown)$/i.test(name))) return undefined;
  return { name, explicit, ...(extraction ? { purpose: 'extract' } : {}) };
}

export type RequestedFile = { kind: 'attachment' }
  | { kind: 'name'; name: string }
  | { kind: 'format'; format: 'html' | 'markdown' };

const outputCommand = /输出(?:为|到)?|另存为|保存为|发布为|导出为|写入|命名为|附上(?:文件)?|附带(?!在)(?:文件)?|另附|\b(?:export|save|write)\s+(?:as|to)\b|\battach(?: the file)?\b/i;
const fileVerb = /交付|提供|生成|发送|给我|导出|\b(?:deliver|return|provide|generate|send|export)\b/i;
const clauseBoundary = /[\n，,。；！？;!?]|\.(?=\s|$)|$/g;
const conjunction = /并且|以及|同时|并|再|、|和|与|及|\band\b/i;
const actionVerb = `(?:${outputCommand.source}|${fileVerb.source}|附在|作为附件|以附件)`;
// Only an independent verb can start the next action. Names and formats may have their own lists.
const actionBoundary = new RegExp(String.raw`(?:(?:${conjunction.source})\s*|(?<=\S)\s+)(?=(?:请\s*)?(?:[把将].{1,24}?)?${actionVerb})|$`, 'gi');
const deliveryQuote = `${quotedFilename.source}|${/‘([^’\n]+)’/.source}`;
const extension = /\.[a-z][a-z0-9]{0,9}/i;
const filename = new RegExp(extension.source + '$', 'i');
const outputName = new RegExp(String.raw`^\s*[:：]?\s*(?:${deliveryQuote}|([^\s，,。；;！？!?]+?${extension.source})(?=$|\s|${conjunction.source}))`, 'i');
const nextItem = new RegExp(String.raw`^\s*(?:${conjunction.source})\s*`, 'i');
const attachmentRequest = /附上|附带|附在|另附|作为附件|以附件|\battach\b|\bas an attachment\b/i;
const fileOutput = new RegExp(`(?:${fileVerb.source}|输出|转成|转为|转换[成为])`
  + /[^。；;]{0,32}(?:文件(?!的|内容|概要|说明)|附件|\b(?:file|attachment)s?\b)/.source, 'i');
const formatToken = /网页|\bhtml?\b|\bmarkdown\b/gi;
const outputFormat = new RegExp(String.raw`^\s*[:：]?\s*(${formatToken.source})(?:\s*(?:文件|格式))?(?=\s*(?:$|${conjunction.source}))`, 'i');
const formatList = new RegExp(`(?:${formatToken.source})`
  + String.raw`(?:(?:\s*(?:文件|格式))?\s*(?:${conjunction.source})\s*(?:${formatToken.source}))*`, 'i');
const conversionFormat = /(?:转成|转为|转换[成为]|\bconvert\b[^,，]{0,24}\bto\b)\s*(?=(网页|html?|markdown))/i;
const onlyBody = /^(?:(?:请|改为|改成)\s*)*(?:(?:只|仅)(?:发(?:送)?|提供|交付)正文|(?:不用|不需要|无需|不必|不要|取消)(?:再)?(?:提供|生成|发送|交付|附上)?(?:实际|任何)?附件(?:了)?|(?:body|text) only|(?:no|without) attachments?)$/i;
const noFile = new RegExp(/(?:不要|不用|无需|不需要|不必|禁止|\b(?:do not|don't|no need to|without)\b).{0,24}/.source
  + String.raw`(?:${actionVerb}|附件|文件|另存|保存|\b(?:file|attachment|save|write)\b)`, 'i');

function outputItems(argument: string): RequestedFile[] {
  const items: RequestedFile[] = [];
  while (argument) {
    // Read a standalone format first so HTML文件和a.md cannot become one bare filename.
    const format = outputFormat.exec(argument);
    const match = format ?? outputName.exec(argument);
    if (!match) break;
    if (format) {
      items.push({ kind: 'format', format: formatOf(format[1]!) });
    } else {
      const name = match.slice(1).find(value => value !== undefined)?.trim();
      if (!name || /[/\\:\x00-\x1f]/.test(name) || !filename.test(name)) break;
      items.push({ kind: 'name', name });
    }
    const rest = argument.slice(match[0].length);
    const separator = nextItem.exec(rest);
    if (!separator) break;
    argument = rest.slice(separator[0].length);
  }
  return items;
}

function formatOf(token: string): 'html' | 'markdown' {
  return token.toLowerCase() === 'markdown' ? 'markdown' : 'html';
}

/** A filename requests a file directly. A format alone still needs a file delivery instruction. */
function actionRequirements(direct: string, original: string, conversion: RegExpExecArray | null, converted?: 'html' | 'markdown'): RequestedFile[] {
  const command = outputCommand.exec(direct) ?? fileVerb.exec(direct);
  if (command) {
    const items = outputItems(original.slice(command.index + command[0].length));
    if (items.some(item => item.kind === 'name')) return items;
  }
  if (!attachmentRequest.test(direct) && !fileOutput.test(direct)) return [];
  // Keep the output list, excluding any input format mentioned before the conversion or action.
  const output = direct.slice(conversion ? conversion.index + conversion[0].length : command?.index ?? 0);
  const formats = formatList.exec(output)?.[0].match(formatToken);
  if (formats) return formats.map(token => ({ kind: 'format', format: formatOf(token) }));
  return [converted ? { kind: 'format', format: converted } : { kind: 'attachment' }];
}

/** Apply direct user file instructions in input order, retaining only requirements after the last explicit waiver. */
export function requestedFiles(inputs: readonly string[]): RequestedFile[] {
  const requirements: RequestedFile[] = [];
  const quotes = new RegExp(deliveryQuote, 'g');
  for (const text of inputs) {
    const original = directArtifactText(text);
    // Keep offsets for quoted filenames following a command outside the quote.
    const masked = original.replace(quotes, quoted => '\uFFFC'.repeat(quoted.length));
    let start = 0;
    let converted: 'html' | 'markdown' | undefined;
    for (const end of masked.matchAll(clauseBoundary)) {
      const direct = masked.slice(start, end.index);
      const clause = original.slice(start, end.index);
      start = end.index + end[0].length;
      if (/说明如何|解释如何|告诉我如何|\bhow to\b/i.test(direct)) continue;
      if (onlyBody.test(direct.trim())) { requirements.length = 0; converted = undefined; continue; }
      if (noFile.test(direct)) continue;
      let actionStart = 0;
      for (const boundary of direct.matchAll(actionBoundary)) {
        const action = direct.slice(actionStart, boundary.index);
        const conversion = conversionFormat.exec(action);
        if (conversion) converted = formatOf(conversion[1]!);
        const found = actionRequirements(action, clause.slice(actionStart, boundary.index), conversion, converted);
        // A bare name such as 研发和生成报告.md has no complete first file before 和.
        if (!found.length && !conversion && outputCommand.test(action) && boundary[0]) continue;
        requirements.push(...found);
        actionStart = boundary.index + boundary[0].length;
      }
    }
  }
  return requirements;
}
