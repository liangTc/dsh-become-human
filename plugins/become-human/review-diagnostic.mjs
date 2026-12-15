// A review receipt may contain private text. Expose only known protocol
// categories. Never interpolate the model's fields, findings or quotations.
const explanations = new Map(Object.entries({
  'not-text':'检查回执缺少文本。',
  'invalid-json':'检查回执无法解析为 JSON。',
  'invalid-review-contract':'检查回执的结构不符合要求。',
  'review-object-required':'检查回执应为单个对象。',
  'misplaced-review-verdict':'整条回复的判定被放进了单句检查。',
  'unexpected-review-fields':'检查回执含有未声明的字段。',
  'missing-review-decision':'检查回执缺少通过或修改的判定。',
  'invalid-review-decision':'检查判定应为 accept 或 revise。',
  'review-issues-array-required':'检查回执的 issues 应为数组。',
  'inconsistent-review-issues':'检查判定和问题数量不一致。',
  'invalid-assessment':'检查说明的格式不符合要求。',
  'invalid-unit-count-or-duplicates':'单句检查缺项、重复或超出了原文范围。',
  'invalid-unit-receipt':'单句检查的编号、用途或字段不符合要求。',
  'inconsistent-unit-decision':'整条回复的判定与单句检查冲突。',
  'invalid-issue-or-span':'检查问题缺少有效分类、原因或可定位的原文。',
  'invalid-person-readings':'人物判断应为数组。',
  'invalid-person-reading':'人物判断缺少对应语句或依据类型。',
  'person-wording-must-be-stated-or-possible':'人物判断没有区分确定和推测。',
  'person-reading-needs-holder-and-exact-unit-claim':'人物判断缺少归属人或对应的原文。',
}));
export function safeReviewDiagnostic(d){
  if(d?.field==='replyReview'&&explanations.has(d.reason))return {field:'replyReview',reason:d.reason};
}
export const reviewExplanation=d=>explanations.get(safeReviewDiagnostic(d)?.reason);
