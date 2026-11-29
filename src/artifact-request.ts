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

const outputCommand = /输出(?:为|到)?|另存为|保存为|发布为|导出为|写入|命名为|附上(?:文件)?|附带(?!在)(?:文件)?|\b(?:export|save|write)\s+(?:as|to)\b|\battach(?: the file)?\b/gi;
const clauseBoundary = /[\n，,。；！？;!?]|\.(?=\s|$)|$/g;
const deliveryQuote = `${quotedFilename.source}|${/‘([^’\n]+)’/.source}`;
const outputName = new RegExp(/^\s*[:：]?\s*/.source
  + `(?:${deliveryQuote}|([^\\s，,。；;！？!?]+))`);
const attachmentRequest = /附上|附带|附在|另附|作为附件|以附件|\battach\b|\bas an attachment\b/i;
const fileOutput = /(?:交付|输出|提供|生成|发送|给我|导出|转成|转换[成为]|\b(?:deliver|return|provide|generate|send|export)\b)[^。；;]{0,32}(?:文件(?!的|内容|概要|说明)|附件|\b(?:file|attachment)s?\b)/i;
const conversionFormat = /(?:转成|转为|转换[成为]|\bconvert\b[^,，]{0,24}\bto\b)\s*(网页|html?|markdown)/i;
const filename = /\.[a-z][a-z0-9]{0,9}$/i;
const onlyBody = /^(?:(?:请|改为|改成)\s*)*(?:(?:只|仅)(?:发(?:送)?|提供|交付)正文|(?:不用|不需要|无需|不必|不要|取消)(?:再)?(?:提供|生成|发送|交付|附上)?(?:实际|任何)?附件(?:了)?|(?:body|text) only|(?:no|without) attachments?)$/i;
const noFile = /(?:不要|不用|无需|不需要|不必|禁止|\b(?:do not|don't|no need to|without)\b).{0,24}(?:附件|文件|附上|附带|输出|另存|保存|写入|\b(?:file|attachment|attach|save|export|write)\b)/i;

function attachmentRequirement(text: string, converted?: 'html' | 'markdown'): RequestedFile | undefined {
  if (!attachmentRequest.test(text) && !fileOutput.test(text)) return undefined;
  if (/网页|\bhtml?\b/i.test(text)) return { kind: 'format', format: 'html' };
  const format = /\bmarkdown\b/i.test(text) && !conversionFormat.test(text) ? 'markdown' : converted;
  return format ? { kind: 'format', format } : { kind: 'attachment' };
}

/** Apply direct user file instructions in input order, retaining only requirements after the last explicit waiver. */
export function requestedFiles(inputs: readonly string[]): RequestedFile[] {
  const requirements: RequestedFile[] = [];
  const quotes = new RegExp(deliveryQuote, 'g');
  for (const text of inputs) {
    const original = directArtifactText(text);
    // Keep offsets for quoted filenames following a command outside the quote.
    const masked = original.replace(quotes, quoted => ' '.repeat(quoted.length));
    let start = 0;
    let converted: 'html' | 'markdown' | undefined;
    for (const end of masked.matchAll(clauseBoundary)) {
      const direct = masked.slice(start, end.index);
      const clause = original.slice(start, end.index);
      start = end.index + end[0].length;
      if (/说明如何|解释如何|\bhow to\b/i.test(direct)) continue;
      if (onlyBody.test(direct.trim())) { requirements.length = 0; converted = undefined; continue; }
      if (noFile.test(direct)) continue;
      const conversion = conversionFormat.exec(direct);
      if (conversion) converted = conversion[1]?.toLowerCase() === 'markdown' ? 'markdown' : 'html';
      const count = requirements.length;
      const commands = [...direct.matchAll(outputCommand)];
      for (const [index, command] of commands.entries()) {
        const next = commands[index + 1]?.index;
        const raw = clause.slice(command.index + command[0].length, next);
        const argument = next === undefined ? raw : raw.replace(/(?:并(?:且)?|以及|\band\b)\s*$/i, '');
        const name = outputName.exec(argument)?.slice(1).find(value => value !== undefined)?.trim();
        const requirement = name && !/[/\\:\x00-\x1f]/.test(name) && filename.test(name)
          ? { kind: 'name' as const, name }
          : attachmentRequirement(direct.slice(command.index, next), converted);
        if (requirement) requirements.push(requirement);
      }
      if (requirements.length === count) {
        const requirement = attachmentRequirement(direct, converted);
        if (requirement) requirements.push(requirement);
      }
    }
  }
  return requirements;
}
