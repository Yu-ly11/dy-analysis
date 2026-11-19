export function assertNoAsrBlame(paragraphs: string[]) {
  for (const paragraph of paragraphs)
    for (const sentence of paragraph.split(/[。！？；\n]/)) {
      const asrError =
        /(?:ASR|转写|识别).{0,12}(?:错误|错乱|乱码|错字|失真|不准|混乱)|(?:错误|乱码).{0,8}(?:转写|识别)/i.test(
          sentence,
        );
      const negativeJudgment =
        /导致|造成|使得|干扰|破坏|失去|无法形成|钩子无效|修正|修改|纠正|优化|检查后期/.test(
          sentence,
        );
      const uncertain =
        /(?:不能|无法|不应|不得|不可|不足以|不宜).{0,12}(?:据此|归因|判断|认定|证明|评价|口误)|不能归咎/.test(
          sentence,
        );
      if (
        ((asrError && negativeJudgment) || sentence.includes("口误")) &&
        !uncertain
      )
        throw new Error(
          "模型将未核实的识别误差归咎于视频内容，报告未通过来源校验。请重试分析；本次不保存错误结论。",
        );
    }
}
