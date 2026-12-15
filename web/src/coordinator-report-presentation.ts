/** UI-only compatibility projection for historical single-line coordinator reports.
 * It is deliberately role-gated so user and member-authored Markdown headings remain intact.
 */
export function normalizeCoordinatorReportText(text: string, coordinatorFinal: boolean): string {
  if (!coordinatorFinal) return text;
  return !text.includes('\n') && text.startsWith('# 任务处理报告 ')
    ? text.replace(/^# /, '')
    : text;
}

// Only Squad's own handoff notices use these sentences. Preserve quoted text,
// historical owner identity, and the original messages in record exports.
export function coordinatorNotice(
  message: { kind: string; author: string; text: string },
  members: readonly { id: string; name: string }[],
): string {
  const { text } = message;
  if (message.kind !== 'notice' || message.author !== 'facilitator') return text;
  const assignment = /^已安排 (\d+) 个独立分片，最多 (\d+) 名成员同时执行；全部结算后归并，再交回 (\S+)。$/u.exec(text);
  if (assignment) {
    const [, parts, capacity, owner] = assignment;
    const name = members.find(member => member.id === owner)?.name;
    if (name) return `已拆分为 ${parts} 项工作，最多 ${capacity} 位成员并行处理。完成后汇总交给${name}。`;
  }
  const reuse = /^已复用 (\d+) 个分片，剩余 (\d+) 个独立分片全部结算后归并，再交回 (\S+)。$/u.exec(text);
  if (reuse) {
    const [, reused, remaining, owner] = reuse;
    const name = members.find(member => member.id === owner)?.name;
    if (name) return `已沿用 ${reused} 项成果。剩余 ${remaining} 项工作完成后，汇总交给${name}。`;
  }
  for (const { id, name } of members) {
    if (text === `讨论已汇总，等待 ${id} 当前工作结算后继续完善方案。`)
      return `讨论已汇总，等${name}完成当前工作后继续完善方案。`;
    if (text === `讨论汇总及成员原始意见已交给 ${id}，已安排继续完善方案。`)
      return `讨论汇总和成员原始意见已交给${name}，由其继续完善方案。`;
    if (text === `阶段成果与缺口已交回 ${id}。`)
      return `阶段成果和待补项已交给${name}。`;
  }
  return text;
}
